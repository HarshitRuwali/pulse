import { describe, expect, test } from 'bun:test'
import { isAbort, type HttpRequest, type Transport } from '../../src/core/http'
import { proxmox } from '../../src/extensions/proxmox'
import { ActivityBoard } from '../../src/state/activity'
import { follow, type Outcome } from '../../src/state/follow'
import { withDemo } from '../../src/demo'
import { AppStore, type Secrets, type Storage } from '../../src/state/store'

function memory() {
  const map = new Map<string, string>()
  const storage: Storage = { getString: (k) => map.get(k), set: (k, v) => { map.set(k, v) }, remove: (k) => { map.delete(k) } }
  const vault = new Map<string, string>()
  const secrets: Secrets = { get: (k) => vault.get(k), set: (k, v) => { vault.set(k, v) }, delete: (k) => { vault.delete(k) } }
  return { map, vault, storage, secrets }
}
const crypto = { sha256: () => '', hmacSha256: () => '', randomHex: () => '' }
function server(sources = [{ uid: 'p1', name: 'A', type: 'prometheus' }, { uid: 'l1', name: 'L', type: 'loki' }]) {
  const requests: HttpRequest[] = []
  const transport: Transport = async (request) => {
    requests.push(request)
    if (request.url.includes('/api/health')) return { status: 200, body: '{"version":"13.0.0"}' }
    if (request.url.includes('/api/datasources')) return { status: 200, body: JSON.stringify(sources) }
    if (request.url.includes('/api2/json/version')) return { status: 200, body: '{"data":{"version":"9.0"}}' }
    return { status: 200, body: '[]' }
  }
  return { transport, requests, crypto }
}
const SECRET = '11111111-2222-3333-4444-555555555555'
const pve = { baseURL: 'https://proxmox.example.com:8006', tokenId: 'app@pve!phone', tokenSecret: SECRET, protectedTags: 'critical' }

describe('connection', () => {
  test('saves the token as a secret only, and survives a restart', async () => {
    const m = memory(); const s = server()
    const store = new AppStore({ ...m, ...s })
    expect(await store.connect('grafana.example.com/', 'tok-1', '')).toBe('13.0.0')
    expect(store.getState().settings).toEqual({ baseURL: 'https://grafana.example.com', hostLabel: 'host', prometheusUID: 'p1', lokiUID: 'l1' })
    expect([...m.map.values()].join()).not.toContain('tok-1')
    const again = new AppStore({ ...m, ...s })
    expect(again.getState().settings?.baseURL).toBe('https://grafana.example.com')
    expect(() => again.api).not.toThrow()
  })
  test('a blank token is reused only for the same address', async () => {
    const m = memory(); const s = server(); const store = new AppStore({ ...m, ...s })
    await store.connect('https://grafana.example.com', 'tok-1', 'host')
    await store.connect('https://grafana.example.com', '', 'instance')
    const before = s.requests.length
    expect(store.connect('https://other.example.com', '', 'host')).rejects.toThrow()
    expect(s.requests.length).toBe(before)
  })
  test('plain http to a full name is refused before anything is sent', () => {
    const s = server(); const store = new AppStore({ ...memory(), ...s })
    expect(store.connect('http://grafana.example.com', 't', 'host')).rejects.toThrow('https')
    expect(s.requests.length).toBe(0)
  })
  test('sign out during connect wins', async () => {
    const m = memory(); const s = server()
    let release = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    const store = new AppStore({ ...m, crypto, transport: async (r) => { await gate; return s.transport(r) } })
    const pending = store.connect('https://grafana.example.com', 'tok', 'host').catch((e: unknown) => e)
    store.signOut(); release()
    expect(isAbort(await pending)).toBe(true)
    expect(m.vault.size).toBe(0)
    expect(store.getState().settings).toBeUndefined()
  })
  test('a datasource that is gone is replaced on reconnect', async () => {
    const m = memory()
    await new AppStore({ ...m, ...server() }).connect('https://grafana.example.com', 't', 'host')
    const store = new AppStore({ ...m, ...server([{ uid: 'p9', name: 'New', type: 'prometheus' }]) })
    await store.connect('https://grafana.example.com', '', 'host')
    expect(store.getState().settings?.prometheusUID).toBe('p9')
    expect(store.getState().settings?.lokiUID).toBeUndefined()
  })
  test('choosing a datasource starts a new connection', async () => {
    const store = new AppStore({ ...memory(), ...server() })
    await store.connect('https://grafana.example.com', 't', 'host')
    const id = store.getState().connectionID
    store.chooseDatasource({ uid: 'p2', name: 'B', type: 'prometheus' })
    expect(store.getState().settings?.prometheusUID).toBe('p2')
    expect(store.getState().connectionID).toBe(id + 1)
  })
})

describe('remembered hosts', () => {
  const host = (name: string) => ({ name, isUp: true, extraLabels: {}, isRemembered: false })
  test('a silent host stays listed until forgotten', async () => {
    const store = new AppStore({ ...memory(), ...server() })
    await store.connect('https://grafana.example.com', 't', 'host')
    const { settings } = store.getState()
    store.withKnownHosts([host('host-a'), host('host-b')], settings)
    expect(store.withKnownHosts([host('host-a')], settings).map((h) => [h.name, h.isUp])).toEqual([['host-a', true], ['host-b', false]])
    store.forgetHost('host-b')
    expect(store.withKnownHosts([host('host-a')], settings).length).toBe(1)
  })
  test('hosts from another server are not mixed in', async () => {
    const store = new AppStore({ ...memory(), ...server() })
    await store.connect('https://grafana.example.com', 't', 'host')
    store.withKnownHosts([host('old')], { baseURL: 'https://other.example.com', hostLabel: 'host' })
    expect(store.withKnownHosts([], store.getState().settings)).toEqual([])
  })
})

describe('extensions', () => {
  test('secrets go to the vault, never to storage or state', async () => {
    const m = memory(); const s = server(); const store = new AppStore({ ...m, ...s })
    expect(await store.saveExtension('proxmox', pve)).toBe('Proxmox VE 9.0')
    expect([...m.map.values()].join() + JSON.stringify(store.getState())).not.toContain(SECRET)
    expect(new AppStore({ ...m, ...s }).session('proxmox')).toBeDefined()
  })
  test('a saved secret is never sent to a different address', async () => {
    const s = server(); const store = new AppStore({ ...memory(), ...s })
    await store.saveExtension('proxmox', pve)
    await store.saveExtension('proxmox', { ...pve, tokenSecret: '' })
    const before = s.requests.length
    expect(store.saveExtension('proxmox', { ...pve, tokenSecret: '', baseURL: 'https://evil.example.com' })).rejects.toThrow('missing')
    expect(s.requests.length).toBe(before)
  })
  test('a new address drops links made for the old one', async () => {
    const store = new AppStore({ ...memory(), ...server() })
    await store.saveExtension('proxmox', pve)
    store.linkHost('proxmox', 'host-a', 'node-a/qemu/104')
    await store.saveExtension('proxmox', { ...pve, tokenSecret: '' })
    expect(store.getState().extensions['proxmox']?.links).toEqual({ 'host-a': 'node-a/qemu/104' })
    await store.saveExtension('proxmox', { ...pve, baseURL: 'https://two.example.com' })
    expect(store.getState().extensions['proxmox']?.links).toEqual({})
  })
  test('sign out removes every secret', async () => {
    const m = memory(); const store = new AppStore({ ...m, ...server() })
    await store.connect('https://grafana.example.com', 't', 'host')
    await store.saveExtension('proxmox', pve)
    store.signOut()
    expect(m.vault.size).toBe(0)
    expect(store.session('proxmox')).toBeUndefined()
  })
  test('settings that fail the check are not saved', () => {
    const m = memory()
    const store = new AppStore({ ...m, crypto, transport: async () => ({ status: 401, body: '' }) })
    expect(store.saveExtension('proxmox', pve)).rejects.toThrow()
    expect(m.vault.size).toBe(0)
    expect(proxmox.fields.some((f) => f.secret)).toBe(true)
  })
})

describe('the Keychain outlives the app', () => {
  test('a fresh install drops what an old one left', () => {
    const m = memory(); m.vault.set('grafana-token', 'old'); m.vault.set('extension.proxmox.tokenSecret', SECRET)
    new AppStore({ ...m, ...server() })
    expect(m.vault.size).toBe(0)
  })
  test('sign out also removes a secret no setting mentions', async () => {
    const m = memory(); const store = new AppStore({ ...m, ...server() })
    m.vault.set('extension.proxmox.tokenSecret', SECRET); store.signOut()
    expect(m.vault.size).toBe(0)
  })
  test('a locked phone is not a signed out one', async () => {
    const m = memory(); const s = server()
    await new AppStore({ ...m, ...s }).connect('https://grafana.example.com', 't', 'host')
    let locked = true
    const store = new AppStore({ ...m, ...s, secrets: { ...m.secrets, get: (k) => { if (locked) throw new Error('locked'); return m.secrets.get(k) } } })
    expect(store.getState().isLocked).toBe(true); expect(m.vault.size).toBe(1)
    locked = false; store.reload()
    expect(store.getState().isLocked).toBe(false); expect(store.getState().settings?.baseURL).toBe('https://grafana.example.com')
  })
})
test('a link corrected while settings are being checked is kept', async () => {
  const m = memory(); const s = server(); let gate: Promise<void> = Promise.resolve(); let open = () => {}
  const store = new AppStore({ ...m, crypto, transport: async (r) => { await gate; return s.transport(r) } })
  await store.saveExtension('proxmox', pve)
  gate = new Promise((resolve) => { open = resolve })
  const saving = store.saveExtension('proxmox', { ...pve, tokenSecret: '' })
  store.linkHost('proxmox', 'host-a', 'node-a/qemu/104'); open(); await saving
  expect(store.getState().extensions['proxmox']?.links).toEqual({ 'host-a': 'node-a/qemu/104' })
})

describe('activity', () => {
  const task = { id: 'x', poll: async () => ({ state: 'succeeded' as const }) }
  test('one action per machine at a time', async () => {
    let finish = (_: Outcome) => {}; const board = new ActivityBoard(() => new Promise((resolve) => { finish = resolve }))
    const first = board.start('a', 'Reboot', async () => task); await Promise.resolve(); await Promise.resolve()
    expect(board.start('a', 'Force stop', async () => task)).rejects.toThrow('Nothing was sent')
    expect(board.isBusy('b')).toBe(false)
    finish({ kind: 'succeeded' }); expect(await first).toEqual({ kind: 'succeeded' }); expect(board.isBusy('a')).toBe(false)
  })
  test('a refusal leaves nothing behind', async () => {
    const board = new ActivityBoard(); await board.start('a', 'Reboot', async () => { throw new Error('no') }).catch(() => {})
    expect(board.getState()).toEqual({})
  })
})

describe('preferences', () => {
  test('bad saved values fall back', () => {
    const m = memory(); m.map.set('installed', 'yes'); m.map.set('refreshSeconds', 'x'); m.map.set('theme', 'x'); m.map.set('settings', '{bad'); m.vault.set('grafana-token', 't')
    const state = new AppStore({ ...m, ...server() }).getState()
    expect([state.refreshSeconds, state.theme, state.appearance, state.settings]).toEqual([30, 'orchid', 'system', undefined])
  })
})

describe('example data and real systems never mix', () => {
  test('connecting a real Grafana from the example drops the example machines and history', async () => {
    const store = new AppStore({ ...memory(), ...server(), transport: withDemo(server().transport) })
    await store.startDemo(); store.recordAction({ via: 'Proxmox VE', target: 'host-a', action: 'Reboot' })
    expect(store.session('proxmox')).toBeDefined()
    await store.connect('https://grafana.example.com', 'tok', 'host')
    expect(store.getState().extensions).toEqual({}); expect(store.session('proxmox')).toBeUndefined(); expect(store.getState().history).toEqual([])
    expect(store.getState().settings?.baseURL).toBe('https://grafana.example.com')
  })
  test('a real system cannot be added to the example', async () => {
    const s = server(); const store = new AppStore({ ...memory(), ...s, transport: withDemo(s.transport) })
    await store.startDemo()
    expect(store.saveExtension('proxmox', pve)).rejects.toThrow('example data'); expect(s.requests.length).toBe(0)
  })
})
test('a late result never lands on another entry', async () => {
  const store = new AppStore({ ...memory(), ...server() }); await store.connect('https://grafana.example.com', 't', 'host')
  const old = store.recordAction({ via: 'x', target: 'a', action: 'Reboot' }); store.signOut()
  await store.connect('https://grafana.example.com', 't', 'host'); store.recordAction({ via: 'x', target: 'b', action: 'Start' }); store.finishAction(old, 'failed')
  expect(store.getState().history.map((e) => [e.target, e.result])).toEqual([['b', 'started']])
})
test('a saved answer belongs to its datasource', async () => {
  const store = new AppStore({ ...memory(), ...server() }); await store.connect('https://grafana.example.com', 't', 'host')
  store.saveSnapshot('hosts', [1], 5); expect(store.readSnapshot('hosts')).toEqual({ data: [1], at: 5 })
  store.chooseDatasource({ uid: 'p2', name: 'B', type: 'prometheus' }); expect(store.readSnapshot('hosts')).toBeUndefined()
})

describe('follow', () => {
  const sleep = async () => {}
  test('reports the real result', async () => {
    let n = 0
    const poll = async () => (++n < 3 ? { state: 'running' as const } : { state: 'failed' as const, message: 'timeout' })
    expect(await follow({ id: 'x', poll }, { sleep })).toEqual({ kind: 'failed', message: 'timeout' })
  })
  test('keeps going after a poll that could not be read', async () => {
    let n = 0
    const poll = async () => { if (++n === 1) throw new Error('no network'); return { state: 'succeeded' as const } }
    expect(await follow({ id: 'x', poll }, { sleep })).toEqual({ kind: 'succeeded' })
  })
  test('never claims success when time runs out', async () => {
    const out = await follow({ id: 'x', poll: async () => ({ state: 'running' as const }) }, { sleep, timeoutMs: 5000 })
    expect(out.kind).toBe('unknown')
  })
})
