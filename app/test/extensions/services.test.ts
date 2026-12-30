import { createHash, createHmac, randomBytes } from 'node:crypto'
import { describe, expect, test } from 'bun:test'
import examples from '../../../helper/protocol-examples.json'
import { AbortError, NetworkError, type HttpRequest, type HttpResponse, type Transport } from '../../src/core/http'
import { extensionById } from '../../src/extensions/registry'
import { createServices, services } from '../../src/extensions/services'
import type { Crypto, Resource } from '../../src/extensions/types'
import { startFakeHelper } from '../../tools/fake-helper'

const KEY = examples.key
const OTHER_KEY = 'ff'.repeat(32)
const TIME = 1_767_225_600
const NONCE = '000102030405060708090a0b0c0d0e0f'
const LINE = `pulse1|host-a|http://192.0.2.10:8765|${KEY}`
const LINE_B = `pulse1|host-b|http://192.0.2.11:8765|${'ab'.repeat(32)}`
const JOB = '0f0e0d0c0b0a09080706050403020100'

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')
const hmac = (key: string, text: string) => createHmac('sha256', Buffer.from(key, 'hex')).update(text, 'utf8').digest('hex')
const crypto: Crypto = { sha256, hmacSha256: hmac, randomHex: (bytes) => randomBytes(bytes).toString('hex') }
const fixed: Crypto = { ...crypto, randomHex: () => NONCE }

function signed(request: HttpRequest, content: unknown, status = 200, key = KEY): HttpResponse {
  const payload = JSON.stringify(content)
  const nonce = request.headers['Pulse-Nonce'] ?? ''
  return { status, body: JSON.stringify({ payload, signature: hmac(key, `pulse1-answer\n${nonce}\n${status}\n${sha256(payload)}`) }) }
}
const UNSIGNED: HttpResponse = { status: 401, body: JSON.stringify({ payload: '{"error":"signature"}', signature: '' }) }

const entry = (state = 'running', over: Record<string, unknown> = {}) =>
  ({ id: 'docker:plex', name: 'plex', kind: 'docker', state, since: TIME, critical: false, ...over })
const SESSION = 'ffeeddccbbaa99887766554433221100'
const listOf = (...list: unknown[]) => ({ machine: 'host-a', session: SESSION, services: list })

type Handler = (request: HttpRequest) => HttpResponse | Error
/** Answers the list, the restart and the job in the ordinary way. */
const serving = (state = 'running', over: Record<string, unknown> = {}): Handler => (request) => {
  if (request.method === 'POST') return signed(request, { job: JOB })
  if (request.url.includes('/v1/jobs/')) return signed(request, { state: 'succeeded' })
  return signed(request, listOf(entry(state, over)))
}
const atPost = (post: Handler, rest: Handler = serving()): Handler => (request) =>
  (request.method === 'POST' ? post(request) : rest(request))

function open(handler: Handler, codes = LINE, useCrypto = crypto) {
  const requests: HttpRequest[] = []
  const transport: Transport = async (request) => {
    requests.push(request)
    const answer = handler(request)
    if (answer instanceof Error) throw answer
    return answer
  }
  const session = createServices({ now: () => TIME * 1000 }).open({ codes }, transport, useCrypto)
  const posts = () => requests.filter((r) => r.method === 'POST')
  return { session, requests, posts }
}

const resource = (status: Resource['status'] = 'running', over: Partial<Resource> = {}): Resource => ({
  id: 'host-a|docker:plex', name: 'plex', host: 'host-a', detail: 'docker on host-a', status,
  tags: [], isProtected: false, isViewOnly: false, ...over,
})

/** Every failure goes through here, so no message can carry a key unnoticed. */
function keyless(error: unknown): string {
  const e = error as Error
  const all = `${e.message} ${e.stack} ${String(e.cause)} ${JSON.stringify(e)}`
  expect(all).not.toContain(KEY)
  expect(all).not.toContain(OTHER_KEY)
  return e.message
}
async function messageOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
  } catch (error) {
    return keyless(error)
  }
  throw new Error('expected a failure')
}
function thrown(action: () => unknown): string {
  try {
    action()
  } catch (error) {
    return keyless(error)
  }
  throw new Error('expected a failure')
}

const add = (saved: string, entered: string) => services.addToList?.(saved, entered) ?? ''

describe('pairing lines', () => {
  test('registered, with one secret list field', () => {
    expect(extensionById('services')).toBe(services)
    expect(services.name).toBe('Services')
    expect(services.fields).toMatchObject([{ key: 'codes', secret: true, required: true, isList: true }])
  })

  test('adds several lines, ignores whitespace and replaces the same machine', () => {
    const saved = add('', `\n  ${LINE}  \r\n\n\t${LINE_B}\n`)
    expect(saved).toBe(`${LINE}\n${LINE_B}`)
    // Another address under a name in use would silently send its actions elsewhere.
    const elsewhere = `pulse1|HOST-A|https://host-a.example.com:9000|${OTHER_KEY}`
    expect(thrown(() => add(saved, elsewhere))).toContain('already paired at http://192.0.2.10:8765')
    const moved = add(services.removeFromList?.(saved, 'host-a') ?? '', elsewhere)
    expect(services.listEntries?.(moved)).toEqual([
      { id: 'host-b', title: 'host-b', subtitle: 'http://192.0.2.11:8765' },
      { id: 'HOST-A', title: 'HOST-A', subtitle: 'https://host-a.example.com:9000' },
    ])
    expect(JSON.stringify(services.listEntries?.(moved))).not.toContain(OTHER_KEY)
    expect(services.removeFromList?.(moved, 'HOST-A')).toBe(LINE_B)
    expect(services.removeFromList?.(LINE, 'host-a')).toBe('')
    expect(services.listEntries?.('')).toEqual([])
  })

  test('a new key for the same address replaces the old one; a shared key is refused', () => {
    expect(add(LINE, `pulse1|host-a|http://192.0.2.10:8765|${OTHER_KEY}`)).toContain(OTHER_KEY)
    expect(thrown(() => add(LINE, `pulse1|host-z|http://192.0.2.99:8765|${KEY}`))).toContain('same key as host-a')
  })
  test('duplicate names in one paste', () => {
    expect(add('', `${LINE}\n${LINE}`)).toBe(LINE)
    const two = `${LINE}\npulse1|host-a|http://192.0.2.12:8765|${KEY}`
    expect(thrown(() => add('', two))).toContain('two different lines for host-a')
    expect(thrown(() => services.open({ codes: two }, async () => UNSIGNED, crypto))).toContain('host-a')
  })

  test('accepted addresses', () => {
    for (const address of ['http://192.0.2.10:1', 'http://[2001:db8::1]:8765', 'http://[::1]:8765', 'http://[::ffff:192.0.2.1]:80',
      'http://[2001:db8:0:0:0:0:0:1]:80', 'http://host-a:8765', 'http://host-a.local:8765', 'http://localhost:8765',
      'https://host-a.example.com:65535', 'HTTPS://Example.com:443']) {
      expect(() => add('', `pulse1|host-a|${address}|${KEY}`)).not.toThrow()
    }
  })

  test('refused addresses', () => {
    for (const address of ['', 'host-a:8765', 'ftp://host-a:1', 'http://host-a', 'http://host-a:0', 'http://host-a:65536',
      'http://host-a:80/', 'http://host-a:80/v1', 'http://host-a:80?x=1', 'http://user@host-a:80', `http://${KEY}@host-a:80`,
      'http://2001:db8::1:80', 'http://[2001:db8]:80', 'http://[1::2::3]:80', 'http://[1:2:3:4:5:6:7:8:9]:80',
      'http://192.0.2.999:80', 'https://192.0.2:80', 'http://host..local:80', 'http://[host-a]:80']) {
      expect(thrown(() => add('', `pulse1|host-a|${address}|${KEY}`))).toContain('address')
    }
    for (const address of ['http://host-a.example.com:80', 'http://192.0.2.10.example.com:80', 'http://host-a.local.example.com:80']) {
      expect(thrown(() => add('', `pulse1|host-a|${address}|${KEY}`))).toContain('iOS blocks plain http')
    }
  })

  test('lines joined by a space, as a one-line field does on paste, are two lines', () => {
    expect(add('', `${LINE} ${LINE_B}`)).toBe(add('', `${LINE}\n${LINE_B}`))
  })
  test('malformed lines say what is wrong without the key', () => {
    const cases: [string, string][] = [
      ['', 'Paste the line'],
      [KEY, 'starts with'],
      [`pulse2|host-a|http://192.0.2.10:1|${KEY}`, 'starts with'],
      [`pulse1|host-a|${KEY}`, 'four parts'],
      [`${LINE}${LINE_B}`, 'four parts'],
      [`pulse1||http://192.0.2.10:1|${KEY}`, 'machine name'],
      [`pulse1|host a|http://192.0.2.10:1|${KEY}`, 'machine name'],
      [`pulse1|${KEY}|http://192.0.2.10:1|host-a`, 'machine name'],
      [`pulse1|host-a|${KEY}|http://192.0.2.10:1`, 'address'],
      [`pulse1|host-a|http://192.0.2.10:1|${KEY.slice(1)}`, '64 characters'],
      [`pulse1|host-a|http://192.0.2.10:1|${KEY.toUpperCase()}`, '64 characters'],
      [`${LINE}\nnonsense`, 'Line 2'],
    ]
    for (const [line, expected] of cases) {
      const message = thrown(() => add('', line))
      expect(message).toContain(expected)
      expect(message.toLowerCase()).not.toContain(KEY.slice(1))
    }
    expect(thrown(() => services.open({ codes: ' ' }, async () => UNSIGNED, crypto))).toContain('at least one')
  })
})

describe('the protocol examples', () => {
  test('requests are signed exactly', async () => {
    for (const example of examples.requests) {
      const id = example.body === '' ? 'docker:plex' : (JSON.parse(example.body) as { id: string }).id
      const { session, requests } = open(serving('running', { id }), LINE, fixed)
      await session.run(resource('running', { id: `host-a|${id}` }), 'restart')
      const sent = requests.find((r) => r.method === example.method)
      expect(sent?.url).toBe(`http://192.0.2.10:8765${example.path}`)
      expect(sent?.body ?? '').toBe(example.body)
      expect(sent?.headers['Pulse-Time']).toBe(example.time)
      expect(sent?.headers['Pulse-Nonce']).toBe(example.nonce)
      expect(sent?.headers['Pulse-Signature']).toBe(example.signature)
    }
  })

  test('answers are verified exactly', async () => {
    for (const { status, payload, signature } of examples.answers) {
      const answer = { status, body: JSON.stringify({ payload, signature }) }
      const { session } = open(atPost(() => answer), LINE, fixed)
      if (status === 200) expect((await session.run(resource(), 'restart')).id).toBe(JOB)
      else expect(await messageOf(session.run(resource(), 'restart'))).toBe('host-a refused: plex is already restarting.')
    }
  })
})

describe('reading', () => {
  test('resources map every state', async () => {
    const odd = 'fsck@dev-disk-by\\x2dlabel:a|b.service'
    const { session } = open((request) => signed(request, listOf(
      entry('running'), entry('stopped', { id: 'a.service', kind: 'systemd', critical: true }), entry('failed', { id: 'b.service' }),
      entry('changing', { id: 'c.service' }), entry('missing', { id: 'd.service' }), entry('new-state', { id: odd, since: null }),
    )))
    const found = await session.resources()
    expect(found.map((r) => [r.status, r.detail])).toEqual([
      ['running', 'docker on host-a'], ['stopped', 'systemd on host-a'], ['stopped', 'docker on host-a, failed'],
      ['unknown', 'docker on host-a, changing'], ['unknown', 'docker on host-a, missing'], ['unknown', 'docker on host-a'],
    ])
    expect(found[0]).toEqual(resource())
    expect(found[1]?.isProtected).toBe(true)
    expect(found[5]?.id).toBe(`host-a|${odd}`)
    expect(found.map((r) => session.actions(r).map((a) => [a.id, a.title, a.risk]))).toEqual([
      [['restart', 'Restart', 'disruptive']], [['start', 'Start again', 'disruptive']], [['start', 'Start again', 'disruptive']], [], [], [],
    ])
  })

  test('one machine down does not hide the other', async () => {
    const { session } = open((request) => (request.url.includes('192.0.2.11')
      ? new NetworkError(`no route, ${KEY}`) : serving()(request)), `${LINE}\n${LINE_B}`)
    const found = await session.resources()
    expect(found.map((r) => [r.id, r.name, r.status, r.detail])).toEqual([
      ['host-a|docker:plex', 'plex', 'running', 'docker on host-a'],
      ['host-b|', 'host-b', 'unknown', 'did not answer'],
    ])
    expect(session.actions(found[1] as Resource)).toEqual([])
    expect(await session.check()).toBe('1 of 2 machines, 1 service')
  })

  test('check counts, and rejects only when none answers', async () => {
    const both: Handler = (r) => (r.url.includes('192.0.2.11') ? signed(r, listOf(entry()), 200, 'ab'.repeat(32)) : serving()(r))
    expect(await open(both, `${LINE}\n${LINE_B}`).session.check()).toBe('2 machines, 2 services')
    const down = open(() => new NetworkError('x'), `${LINE}\n${LINE_B}`)
    expect(await messageOf(down.session.check())).toBe('Could not reach host-a.')
    expect((await down.session.resources()).map((r) => r.id)).toEqual(['host-a|', 'host-b|'])
    expect(await messageOf(open(() => UNSIGNED).session.check())).toBe('host-a: The key does not match. Pair this machine again.')
  })

  test('a cancelled reading is cancelled, not a machine that is down', async () => {
    expect(await messageOf(open(() => new AbortError()).session.resources())).toBe('Cancelled')
  })

  test('an unreadable list is not used', async () => {
    for (const content of [{}, listOf(null), listOf(entry('running', { critical: 'no' })), listOf(entry(), entry()), listOf(entry('running', { id: 7 }))]) {
      const { session } = open((request) => signed(request, content))
      expect((await session.resources())[0]?.detail).toBe('unreadable answer')
    }
  })
})

describe('signatures', () => {
  const good = (request: HttpRequest) => signed(request, listOf(entry()))
  const altered = (change: (envelope: { payload: string; signature: string }) => void, status?: number): Handler => (request) => {
    const answer = good(request)
    const envelope = JSON.parse(answer.body) as { payload: string; signature: string }
    change(envelope)
    return { status: status ?? answer.status, body: JSON.stringify(envelope) }
  }

  test('tampered, replayed, unsigned and foreign answers are ignored', async () => {
    let old: HttpResponse | undefined
    const replayed: Handler = (request) => (old ??= good(request))
    const first = open(replayed)
    expect((await first.session.resources())[0]?.name).toBe('plex')
    const handlers: Handler[] = [
      replayed,
      altered((e) => { e.payload = e.payload.replace('plex', 'evil') }),
      altered((e) => { e.signature = e.signature.slice(0, -1) + (e.signature.endsWith('0') ? '1' : '0') }),
      altered((e) => { e.signature = e.signature.slice(0, -1) }),
      altered((e) => { e.signature = `${e.signature}0` }),
      altered((e) => { e.signature = '' }),
      altered(() => {}, 201),
      (request) => signed(request, listOf(entry()), 200, OTHER_KEY),
      () => ({ status: 200, body: JSON.stringify(listOf(entry())) }),
      () => ({ status: 502, body: '<html>' }),
    ]
    for (const handler of handlers) {
      const { session } = open(handler)
      expect((await session.resources())[0]).toMatchObject({ status: 'unknown', detail: 'answer not signed' })
    }
  })

  test('a wrong key says only that', async () => {
    const answer = { status: 401, body: JSON.stringify({ payload: `{"error":"clock","time":1,"message":"${KEY}"}`, signature: '' }) }
    const { session, posts } = open(() => answer)
    expect((await session.resources())[0]?.detail).toBe('key does not match')
    expect(await messageOf(session.run(resource(), 'restart'))).toBe('The key does not match. Pair this machine again.')
    expect(posts()).toHaveLength(0)
  })

  test('clock skew says which side and how much', async () => {
    const skewed = (by: number): Handler => (request) => signed(request, { error: 'clock', message: 'x', time: TIME + by }, 401)
    const behind = open(skewed(-300))
    expect((await behind.session.resources())[0]?.detail).toBe('clock 5 minutes behind')
    expect(await messageOf(behind.session.check())).toContain('The clock on host-a is 5 minutes behind this phone\'s')
    expect(await messageOf(open(skewed(90)).session.check())).toContain('90 seconds ahead of this phone\'s')
    expect(await messageOf(open(skewed(10_800)).session.check())).toContain('3 hours ahead')
  })

  test('what a helper says is shown without anything shaped like a key', async () => {
    const { session } = open(atPost((request) => signed(request, { error: 'busy', message: `bad ${KEY} ${OTHER_KEY.toUpperCase()}` }, 409)))
    expect(await messageOf(session.run(resource(), 'restart'))).toBe('host-a refused: bad [key] [key].')
  })

  test('a failing crypto does not leak the key', async () => {
    const broken: Crypto = { ...crypto, hmacSha256: (key) => { throw new Error(key) } }
    const { session, requests } = open(serving(), LINE, broken)
    expect(await messageOf(session.run(resource(), 'restart'))).toContain('Nothing was sent')
    expect(requests).toHaveLength(0)
  })
})

describe('running', () => {
  test('every action from every state', async () => {
    const allowed: Record<string, string[]> = { restart: ['running'], start: ['stopped', 'failed'] }
    for (const state of ['running', 'stopped', 'failed', 'changing', 'missing']) {
      for (const action of ['restart', 'start']) {
        const { session, posts } = open(serving(state))
        if (allowed[action]?.includes(state)) {
          const task = await session.run(resource(state === 'running' ? 'running' : 'stopped'), action)
          expect(await task.poll()).toEqual({ state: 'succeeded' })
          expect(posts().map((r) => r.body)).toEqual([`{"id":"docker:plex","session":"${SESSION}"}`])
        } else {
          expect(await messageOf(session.run(resource(), action))).toStartWith('Nothing was sent: ')
          expect(posts()).toHaveLength(0)
        }
      }
    }
  })

  test('gone, newly critical, unpaired, unreadable or unknown action: nothing is sent', async () => {
    const cases: [Handler, Resource, string][] = [
      [(r) => signed(r, listOf()), resource(), 'restart'],
      [serving('running', { critical: true }), resource(), 'restart'],
      [serving(), resource('running', { id: 'host-z|docker:plex' }), 'restart'],
      [serving(), resource('unknown', { id: 'host-a|' }), 'restart'],
      [serving(), resource(), 'stop'],
      [() => new NetworkError('x'), resource(), 'restart'],
    ]
    for (const [handler, what, action] of cases) {
      const { session, posts } = open(handler)
      expect(await messageOf(session.run(what, action))).toStartWith('Nothing was sent: ')
      expect(posts()).toHaveLength(0)
    }
    const confirmed = open(serving('running', { critical: true }))
    await confirmed.session.run(resource('running', { isProtected: true }), 'restart')
    expect(confirmed.posts()).toHaveLength(1)
  })

  test('a lost, forged or unclear answer after the POST: sent once, and check first', async () => {
    const answers: Handler[] = [
      () => new NetworkError('lost'),
      () => new AbortError(),
      (r) => signed(r, { job: JOB }, 200, OTHER_KEY),
      () => ({ status: 409, body: '{}' }),
      (r) => signed(r, { error: 'internal', message: 'broke' }, 500),
      (r) => signed(r, { error: 'replay', message: 'seen' }, 401),
      (r) => signed(r, { job: '../x' }),
      (r) => signed(r, {}),
    ]
    for (const post of answers) {
      const { session, posts } = open(atPost(post))
      expect(await messageOf(session.run(resource(), 'restart'))).toContain('may have been started. Check')
      expect(posts()).toHaveLength(1)
    }
  })

  test('a signed refusal says that and no more', async () => {
    for (const [status, error] of [[400, 'bad-request'], [403, 'not-listed'], [409, 'busy'], [429, 'slow-down']] as const) {
      const { session, posts } = open(atPost((r) => signed(r, { error, message: 'no' }, status)))
      expect(await messageOf(session.run(resource(), 'restart'))).toBe('host-a refused: no.')
      expect(posts()).toHaveLength(1)
    }
  })

  test('two taps send one restart', async () => {
    const { session, posts } = open(serving())
    const first = session.run(resource(), 'restart')
    expect(await messageOf(session.run(resource(), 'restart'))).toContain('already being sent')
    await first
    expect(posts()).toHaveLength(1)
  })

  test('job results', async () => {
    const job = async (answer: Handler) => {
      const { session } = open((r) => (r.url.includes('/v1/jobs/') ? answer(r) : serving()(r)))
      return (await session.run(resource(), 'restart')).poll()
    }
    expect(await job((r) => signed(r, { state: 'running' }))).toEqual({ state: 'running' })
    expect(await job((r) => signed(r, { state: 'failed', message: 'it died' }))).toEqual({ state: 'failed', message: 'it died' })
    const gone = await job((r) => signed(r, { error: 'not-found', message: 'x' }, 404))
    expect(gone.state).toBe('unknown')
    expect(gone.state === 'unknown' ? gone.message : '').toContain('Check the service')
    expect((await job((r) => signed(r, { state: 'unknown', message: 'took too long' }))).state).toBe('unknown')
    // Nothing that is not a verified result counts as one.
    for (const answer of [(r: HttpRequest) => signed(r, { state: 'done' }), () => ({ status: 404, body: '' }),
      (r: HttpRequest) => signed(r, { state: 'succeeded' }, 200, OTHER_KEY), () => new NetworkError('x')]) {
      expect(await messageOf(job(answer))).not.toBe('')
    }
  })

  test('the key is in no URL, header or body, and nonces are not reused', async () => {
    const { session, requests } = open(serving())
    await (await session.run(resource(), 'restart')).poll()
    expect(requests).toHaveLength(3)
    expect(JSON.stringify(requests)).not.toContain(KEY)
    expect(new Set(requests.map((r) => r.headers['Pulse-Nonce'])).size).toBe(3)
  })
})

describe('against the fake helper', () => {
  const overHttp: Transport = async ({ url, ...init }) => {
    const response = await fetch(url, init)
    return { status: response.status, body: await response.text() }
  }

  test('list, restart, a failing job, a forgotten job, skew, replay and a wrong key', async () => {
    let clock = TIME * 1000
    const fake = startFakeHelper({ port: 0, jobMs: 1000, now: () => clock })
    try {
      const ext = createServices({ now: () => clock })
      const session = ext.open({ codes: fake.pairing }, overHttp, crypto)
      expect(await session.check()).toBe('1 machine, 6 services')
      const find = async (name: string) => (await session.resources()).find((r) => r.name === name) as Resource

      const plex = await session.run(await find('plex'), 'restart')
      expect(await plex.poll()).toEqual({ state: 'running' })
      clock += 1000
      expect(await plex.poll()).toEqual({ state: 'succeeded' })

      const backup = await session.run(await find('backup'), 'start')
      clock += 1000
      expect((await backup.poll()).state).toBe('failed')

      const odd = await session.run(await find('fsck@dev-disk-by\\x2dlabel-data'), 'restart')
      fake.forgetJobs()
      expect((await odd.poll()).state).toBe('unknown')

      const skewed = createServices({ now: () => clock - 120_000 }).open({ codes: fake.pairing }, overHttp, crypto)
      expect(await messageOf(skewed.check())).toContain('2 minutes ahead')
      expect(await session.check()).toBe('1 machine, 6 services')

      const repeating = ext.open({ codes: fake.pairing }, overHttp, fixed)
      await repeating.check()
      expect(await messageOf(repeating.check())).toContain('already received')

      const stranger = ext.open({ codes: fake.pairing.replace(KEY, OTHER_KEY) }, overHttp, crypto)
      expect(await messageOf(stranger.check())).toBe('host-a: The key does not match. Pair this machine again.')

      const log = await (await fetch(`${fake.address}/ctl/log`)).text()
      expect(log).toContain('/v1/restart')
      expect(log).not.toContain(KEY)
    } finally {
      await fake.stop()
    }
  })
})
