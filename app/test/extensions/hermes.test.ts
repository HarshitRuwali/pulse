import { afterAll, describe, expect, test } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { triageQuestion } from '../../src/core/triage'
import type { AlertInstance } from '../../src/core/types'
import { NetworkError, type HttpRequest, type HttpResponse, type Transport } from '../../src/core/http'
import { hermes, RefusedError } from '../../src/extensions/hermes'
import type { Assistant, TriageState } from '../../src/extensions/types'
import type { TriageRecord } from '../../src/state/store'
import { TriageDesk } from '../../src/state/triage'
import { FAKE_ANSWER, FAKE_HERMES_TOKEN, startFakeHermes } from '../../tools/fake-hermes'

const crypto = { sha256: () => '', hmacSha256: () => '', randomHex: (n: number) => randomBytes(n).toString('hex') }
const overHttp: Transport = async ({ url, method, headers, body }) => {
  const r = await fetch(url, { method, headers, ...(body === undefined ? {} : { body }) })
  return { status: r.status, body: await r.text() }
}
const messageOf = (p: Promise<unknown>) => p.then(() => '', (e: Error) => e.message)
const open = (transport: Transport, baseURL = 'https://hermes.example.com', token = 'secret-token') => hermes.open({ baseURL, token }, transport, crypto)
const result = (value: unknown): HttpResponse => ({ status: 200, body: JSON.stringify({ jsonrpc: '2.0', id: '1', result: value }) })
const task = (state: string, text = '', contextId = 'c') => ({ id: 't', contextId, status: { state: `TASK_STATE_${state}`, ...(text ? { message: { parts: [{ text }] } } : {}) } })
const alert: AlertInstance = { id: 'x', name: 'RebootRequired', state: 'firing', activeSince: 0, labels: { host: 'host-a' }, annotations: { summary: 's'.repeat(5000) } }

describe('address', () => {
  const said = (baseURL: string) => { try { open(overHttp, baseURL); return '' } catch (e) { return (e as Error).message } }
  test('the token never goes over a path that is not encrypted', () => {
    for (const ok of ['https://hermes.example.com', 'hermes.example.com/infra', 'http://100.64.0.0:9900', 'http://localhost:9900', 'http://[fd7a:115c:a1e0::1]:9900']) expect(said(ok)).toBe('')
    // Just outside Tailscale's range, and a leading zero that some parsers read as octal.
    const near = [[100, 128, 0, 1], [100, 63, 0, 1], [100, '064', 0, 1]].map((parts) => `http://${parts.join('.')}:9900`)
    for (const bad of [...near, 'http://192.0.2.10:9900', 'http://hermes', 'http://hermes.local', 'http://100.64.0.0.example.com']) expect(said(bad)).toContain('Use https')
    expect(said('ftp://x')).toContain('not valid')
  })
})

describe('protocol', () => {
  test('asks once with its own conversation and a bearer token', async () => {
    const sent: HttpRequest[] = []
    const { assistant } = open(async (r) => { sent.push(r); return result({ task: task('COMPLETED', 'fine') }) }, 'https://hermes.example.com/infra/')
    expect(await assistant?.ask('c', 'why?')).toEqual({ state: 'answered', text: 'fine' })
    expect(sent.map((r) => [r.method, r.url, r.headers['Authorization']])).toEqual([['POST', 'https://hermes.example.com/infra/', 'Bearer secret-token']])
    expect(JSON.parse(sent[0]?.body ?? '')).toMatchObject({ method: 'SendMessage', params: { message: { role: 'ROLE_USER', contextId: 'c', parts: [{ text: 'why?' }] } } })
  })
  test('every state', async () => {
    const read = (value: unknown) => open(async () => result({ tasks: [value] })).assistant?.read('c')
    expect(await read(task('WORKING'))).toEqual({ state: 'working' })
    expect(await read(task('INPUT_REQUIRED', 'which?'))).toEqual({ state: 'asks', text: 'which?' })
    expect(await read(task('FAILED', 'late'))).toEqual({ state: 'failed', message: 'late' })
    expect((await read(task('COMPLETED')))?.state).toBe('failed')
    expect(await read(task('COMPLETED', 'not mine', 'other'))).toEqual({ state: 'none' })
    expect(await messageOf(read(task('ODD')) as Promise<unknown>)).toContain('could not be read')
  })
  test('refusals are told apart from lost answers, and no error holds the token', async () => {
    for (const [status, body, expected] of [[401, '{}', 'does not accept'], [403, '{}', 'A2A_TRUSTED_PEERS'], [429, '{}', 'too many'],
      [200, '{"error":{"message":"method not found"}}', 'method not found']] as const) {
      const error = await open(async () => ({ status, body })).check().catch((e: Error) => e)
      expect(error).toBeInstanceOf(RefusedError); expect((error as Error).message).toContain(expected); expect((error as Error).message).not.toContain('secret-token')
    }
    for (const body of ['<html>', '{}', '[]']) expect(await open(async () => ({ status: 200, body })).check().catch((e: Error) => e)).not.toBeInstanceOf(RefusedError)
  })
})

test('the question holds the alert, stays small and asks for no changes', () => {
  const text = triageQuestion(alert, ['Proxmox VE'])
  for (const part of ['RebootRequired', '"host": "host-a"', 'Change nothing', 'Proxmox VE', '1970-01-01']) expect(text).toContain(part)
  expect(text.length).toBeLessThan(4000)
})

describe('the desk', () => {
  /** Time only passes when the desk sleeps. */
  function desk(assistant: Partial<Assistant>) {
    let now = 0
    const records: Record<string, TriageRecord> = {}
    const it = new TriageDesk({ get: (k) => records[k], set: (k, r) => { records[k] = r }, assistant: () => assistant as Assistant },
      () => String(now), async (ms) => { now += ms; await Promise.resolve() }, () => now)
    return { it, records, at: () => now }
  }
  const lost = () => Promise.reject(new NetworkError('cut'))
  test('a cut connection does not lose the answer, and nothing is sent twice', async () => {
    let asked = 0
    const states: TriageState[] = [{ state: 'none' }, { state: 'working' }, { state: 'answered', text: 'found it' }]
    const { it, records } = desk({ ask: () => { asked++; return lost() }, read: async () => states.shift() ?? { state: 'none' } })
    it.ask('a', 'q'); it.ask('a', 'q'); await it.follow('a'); await Bun.sleep(5)
    expect(asked).toBe(1); expect(records['a']).toMatchObject({ status: 'answered', text: 'found it' })
  })
  test('after a restart of the app the open question is followed', async () => {
    const { it, records } = desk({ read: async () => ({ state: 'answered', text: 'late' }) })
    records['a'] = { conversation: 'old', askedAt: 0, status: 'working' }
    await it.follow('a'); expect(records['a']).toMatchObject({ conversation: 'old', status: 'answered', text: 'late' })
  })
  test('a question still being sent is not given up, however long that takes', async () => {
    let finish: (s: TriageState) => void = () => {}
    let reads = 0
    const { it, records } = desk({ ask: () => new Promise((r) => { finish = r }), read: async () => { if (++reads === 40) finish({ state: 'answered', text: 'late' }); return { state: 'none' } } })
    it.ask('a', 'q', 7); await Bun.sleep(5); expect(records['a']).toMatchObject({ status: 'answered', text: 'late', firing: 7 })
  })
  test('too many requests is waited out', async () => {
    let reads = 0
    const { it, records } = desk({ read: async () => { if (++reads < 30) throw new RefusedError('slow down', true); return { state: 'answered', text: 'x' } } })
    records['a'] = { conversation: 'c', askedAt: 0, status: 'working' }; await it.follow('a'); expect(records['a']?.status).toBe('answered')
  })
  test('after a night in a drawer the first failed read ends nothing, and a lost answer can be looked up again', async () => {
    let isUp = false
    const { it, records } = desk({ read: async () => { if (!isUp) throw new NetworkError('off'); return { state: 'answered', text: 'kept' } } })
    records['a'] = { conversation: 'c', askedAt: -9e7, status: 'working' }
    const following = it.follow('a'); await Promise.resolve(); expect(records['a']?.status).toBe('working'); await following
    expect(records['a']).toMatchObject({ status: 'failed', isLost: true })
    isUp = true; it.checkAgain('a'); await Bun.sleep(2); expect(records['a']).toMatchObject({ conversation: 'c', status: 'answered', text: 'kept' }); expect(records['a']?.isLost).toBeUndefined()
  })
  test('unknown to Hermes: said after half a minute, not before', async () => {
    const { it, records, at } = desk({ read: async () => ({ state: 'none' }) })
    records['a'] = { conversation: 'c', askedAt: 0, status: 'working' }
    await it.follow('a'); expect(records['a']?.text).toContain('no record'); expect(at()).toBeGreaterThan(29_000); expect(at()).toBeLessThan(45_000)
  })
  test('out of reach is waited out, but not for ever', async () => {
    const { it, records, at } = desk({ read: lost })
    records['a'] = { conversation: 'c', askedAt: 0, status: 'working' }
    await it.follow('a'); expect(records['a']?.status).toBe('failed'); expect(at()).toBeGreaterThan(5 * 60_000); expect(at()).toBeLessThan(15 * 60_000)
  })
  test('a late answer never lands on a newer question', async () => {
    let finish: (s: TriageState) => void = () => {}
    const { it, records } = desk({ ask: () => new Promise((r) => { finish = r }), read: async () => ({ state: 'working' }) })
    it.ask('a', 'q'); records['a'] = { conversation: 'newer', askedAt: 9, status: 'working' }
    finish({ state: 'answered', text: 'old' }); await Bun.sleep(1); expect(records['a']).toMatchObject({ conversation: 'newer', status: 'working' })
  })
})

describe('against the fake Hermes', () => {
  const fake = startFakeHermes({ port: 0, answerMs: 60 })
  afterAll(() => { void fake.stop() })
  test('connects, answers, and a wrong token is refused', async () => {
    const session = open(overHttp, fake.address, FAKE_HERMES_TOKEN)
    expect(await session.check()).toBe('argus')
    const asked = session.assistant?.ask('c1', 'why?'); await Bun.sleep(20)
    expect(await session.assistant?.read('c1')).toEqual({ state: 'working' }); expect(await asked).toEqual({ state: 'answered', text: FAKE_ANSWER })
    expect(await session.assistant?.read('c1')).toEqual({ state: 'answered', text: FAKE_ANSWER }); expect(await session.assistant?.read('c2')).toEqual({ state: 'none' })
    expect(await messageOf(open(overHttp, fake.address, 'wrong').check())).toContain('does not accept')
  })
})
