import { nativeView, network, phone } from './native'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act } from 'react'
import { create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { startFakeGrafana, FAKE_GRAFANA_TOKEN } from '../../tools/fake-grafana'
import { startFakeHelper } from '../../tools/fake-helper'
import { FAKE_HERMES_TOKEN, startFakeHermes } from '../../tools/fake-hermes'
import { startFakeProxmox, FAKE_TOKEN_ID, FAKE_TOKEN_SECRET } from '../../tools/fake-proxmox'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const grafana = startFakeGrafana(0)
const proxmox = startFakeProxmox(0, 30)
const hermes = startFakeHermes({ port: 0, answerMs: 250 })
const helper = startFakeHelper({ port: 0, jobMs: 30, machine: 'host-b' })
let ui: ReactTestRenderer

const sleep = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms) })
/** Waits for the answers the app asked for, at most 60 ms. With `ms`, waits exactly that long. */
const settle = async (ms?: number) => {
  if (ms !== undefined) { await act(() => sleep(ms)); return }
  const end = performance.now() + 60
  // Drawing an answer can ask the next question, so look again after each round.
  do await act(async () => { do await sleep(1); while (network.open > 0 && performance.now() < end) })
  while (network.open > 0 && performance.now() < end)
}
/** The page on top. */
const page = (): ReactTestInstance => ui.root.findAll((n) => (n.type as unknown) === 'screen-host').at(-1) as ReactTestInstance
const all = (type: string) => page().findAll((n) => (n.type as unknown) === type)
const texts = () => all('Text').map((n) => String(n.props['children'] ?? '')).join('\n')
const button = (label: string) => {
  const found = all('Touchable').find((n) => (n.props['role'] ?? 'button') === 'button' && String(n.props['label']).toLowerCase().startsWith(label.toLowerCase()))
  if (!found) throw new Error(`No button "${label}". There are: ${all('Touchable').filter((n) => (n.props['role'] ?? 'button') === 'button').map((n) => n.props['label']).join(' | ')}`)
  return found
}
const press = async (label: string, ms?: number) => { await act(async () => { button(label).props['onActivate']() }); await settle(ms) }
const type = (label: string, text: string) => act(async () => { all('NativeTextField').find((n) => n.props['label'] === label)?.props['onChange'](text) })
const until = async (what: string, ms = 4000) => {
  for (let waited = 0; waited < ms; waited += 10) { if (texts().includes(what)) return; await settle(10) }
  throw new Error(`Never showed "${what}". It shows:\n${texts()}`)
}

let store: typeof import('../../src/state/device').store
beforeAll(async () => {
  store = (await import('../../src/state/device')).store
  const { App } = await import('../../src/App')
  await act(async () => { ui = create(<App />, { createNodeMock: () => nativeView }) })
})
afterAll(async () => { await act(async () => { ui.unmount() }); grafana.stop(true); proxmox.stop(); helper.stop(); void hermes.stop() })

test('a token is hidden while it is entered, and the eye shows it', async () => {
  const revealed = () => all('NativeTextField').find((n) => n.props['label'] === 'Service account token')?.props['revealed']
  expect(revealed()).toBe(false); expect(() => button('Show Service account token')).toThrow(); expect(() => button('Show Grafana address')).toThrow()
  await type('Service account token', 'x'); expect(revealed()).toBe(false)
  await press('Show Service account token'); expect(revealed()).toBe(true); await press('Hide Service account token'); expect(revealed()).toBe(false)
  // Emptied while shown: the next one starts hidden.
  await press('Show Service account token'); await type('Service account token', ''); expect(revealed()).toBe(false)
})
test('connects from the first screen', async () => {
  expect(texts()).toContain('your machines, in your pocket.')
  await type('Grafana address', `http://localhost:${grafana.port}`)
  await type('Service account token', FAKE_GRAFANA_TOKEN)
  await press('Connect')
  await until('host-c is down.')
  await until('average cpu')
  expect(phone.secrets.get('grafana-token')).toBe(FAKE_GRAFANA_TOKEN)
})
/** What Grafana was asked about hosts and alerts so far. */
const asked = async () => ((await (await fetch(`http://localhost:${grafana.port}/ctl/log`)).json()) as string[])
  .filter((line) => line.includes('/v1/rules') || line.includes('node_uname_info[30d]')).map((line) => (line.includes('rules') ? 'alerts' : 'hosts'))
test('screens share what they ask of Grafana, until something was done', async () => {
  // The dock and Fleet both show alerts, which takes two requests. The third asks for the hosts.
  expect((await asked()).sort()).toEqual(['alerts', 'alerts', 'hosts'])
  await press('host-a'); await until('cores'); await press('Back'); await press('alerts'); await until('MemoryAlmostFull'); await press('logs'); await until('host-b'); await press('fleet')
  expect((await asked()).length).toBe(3)
  // After an action, or a tap on a notification, the next screen asks again.
  const { expireAnswers } = await import('../../src/state/hooks')
  await act(async () => { expireAnswers() }); await press('host-a'); await until('cores'); await settle(); expect((await asked()).length).toBe(6)
  await press('Back')
})
test('a failed request is not taken for an answer: every page asks again', async () => {
  const { expireAnswers } = await import('../../src/state/hooks')
  const real = globalThis.fetch; let tries = 0
  globalThis.fetch = (async () => { tries++; throw new Error('no network') }) as unknown as typeof fetch
  try {
    await act(async () => { expireAnswers() }); await press('alerts'); await until('Retry'); const first = tries
    await press('fleet'); await until('Retry'); expect(tries).toBeGreaterThan(first)
  } finally { globalThis.fetch = real }
  await press('alerts'); await until('MemoryAlmostFull'); expect(texts()).not.toContain('Retry')
  await press('fleet'); await until('average cpu'); expect(texts()).not.toContain('Retry')
})
test('the widgets get the same news, and no secrets', () => {
  const widget = JSON.parse(phone.widget ?? '{}'); expect([widget.up, widget.down, widget.alerts]).toEqual([6, ['host-c'], 3]); expect(widget.spark.length).toBeGreaterThan(20); expect(phone.widget).not.toContain(FAKE_GRAFANA_TOKEN)
})
test('fleet: list layout', async () => { await press('List'); expect(texts()).toContain('host-stuck'); await press('Graphs') })
test('alerts, then one alert, then its machine', async () => {
  await press('alerts'); await until('MemoryAlmostFull'); expect(texts()).toContain('BackupAge')
  await press('MemoryAlmostFull'); await until('severity')
  await press('Open host-stuck'); await until('root disk'); await until('cores')
  await press('Back'); await press('Back')
})
test('silencing one alert, then unsilencing it', async () => {
  await press('alerts'); await until('MemoryAlmostFull')
  await press('MemoryAlmostFull'); await until('Only this alert')
  await press('1 hour'); await until('Silence: 1 hour')
  await press('Silence: 1 hour'); await until('Silenced until', 4000)
  await press('Unsilence'); await until('Only this alert', 4000)
  await press('Back')
  expect(() => button('boards')).not.toThrow()
})
test('boards: variables resolve and every kind of panel draws', async () => {
  await press('boards'); await until('Service overview')
  await press('Service overview'); await until('Error budget'); await until('42%')
  for (const text of ['Queries for other datasources', 'This panel type is not drawn', 'Example data for the demo.']) expect(texts()).toContain(text)
  await press('site: north'); await press('south'); await until('Error budget')
  await press('Back')
})
test('logs by machine', async () => { await press('logs'); await until('host-a'); await press('host-a'); await until('upstream refused'); await press('Back') })
test('settings: theme, datasource, refresh', async () => {
  await press('settings'); await until('Metrics, long term')
  for (const theme of ['signal', 'ember', 'graphite', 'orchid']) await press(`${theme} theme`)
  await press('Metrics, long term'); await until('Metrics, long term')
  await press('1 min')
})

test('notifications: off when iOS refuses, on when it allows', async () => {
  phone.permission = 'off'; await press('Alert notifications'); expect(phone.watching).toBeUndefined(); expect(texts()).toContain('iOS is blocking them')
  phone.permission = 'on'; await press('Alert notifications'); expect(phone.watching).toBe(`http://localhost:${grafana.port}`)
  expect(texts()).toContain('It has not run yet.'); expect(phone.seen.sort()).toEqual(['BackupAge', 'HostDown', 'MemoryAlmostFull'])
})

const act_ = async (host: string, action: string) => {
  await press(host); await until('Wrong machine?'); await press(action)
}
const sent = (path: string) => proxmox.log.filter((l) => l.method === 'POST' && l.path.includes(path)).length
test('proxmox connects from settings', async () => {
  await press('Proxmox VE'); await until('Protected tags')
  await type('Address', `http://localhost:${new URL(proxmox.url).port}`)
  await type('Token ID', FAKE_TOKEN_ID); await type('Token secret', FAKE_TOKEN_SECRET)
  await press('Connect'); await until('7 machines. Open Fleet and tap one'); await until('unlocked')
  await press('Back'); await press('Back'); await press('fleet'); await until('host-a')
})
test('nothing is sent when Face ID is cancelled', async () => {
  await act_('host-a', 'Reboot'); phone.auth = 'cancelled'
  await press('hold to reboot'); expect(sent('/100/status/')).toBe(0)
})
test('reboot is sent once and its real result is shown', async () => {
  phone.auth = 'ok'
  await press('hold to reboot'); await until('done.', 8000)
  expect(sent('/100/status/reboot')).toBe(1); expect(phone.reasons.at(-1)).toContain('host-a')
  // What Grafana said before the reboot no longer counts.
  const before = (await asked()).length; await press('Back'); await settle(200); expect((await asked()).length).toBe(before + 3); await press('Back')
})
test('a reboot takes a snapshot first, and turning it off sends only the reboot', async () => {
  const before = proxmox.log.length
  try { await press('Reboot') } catch { await act_('host-a', 'Reboot') }
  await until('Take a snapshot first')
  await press('hold to reboot'); await until('done.', 8000)
  const posts = proxmox.log.slice(before).filter((l) => l.method === 'POST')
  expect(posts[0]?.path).toContain('/snapshot'); expect(posts[1]?.path).toContain('/status/reboot')
  await press('Back')
  const snapshots = proxmox.log.filter((l) => l.method === 'POST' && l.path.includes('/snapshot')).length
  await press('Reboot'); await until('Take a snapshot first'); await press('Take a snapshot first')
  await press('hold to reboot'); await until('done.', 8000)
  expect(proxmox.log.filter((l) => l.method === 'POST' && l.path.includes('/snapshot')).length).toBe(snapshots)
  await press('Back'); await settle(200)
  try { await press('Back') } catch { /* already on Fleet */ }
  try { await press('fleet') } catch { /* already on Fleet */ }
})
test('an alert has the buttons of the machine it is about', async () => {
  const before = proxmox.log.filter((l) => l.method === 'POST').length
  await press('alerts'); await press('MemoryAlmostFull'); await until('Force stop'); button('Shut down'); button('Open host-stuck')
  await press('Reboot'); await until('hold to reboot'); expect(texts()).toContain('host-stuck'); await press('Back')
  // An alert about no machine has none.
  await press('Back'); await press('BackupAge'); await until('labels'); await settle(200); expect(() => button('Reboot')).toThrow()
  await press('Back'); await press('fleet'); await until('host-a'); expect(proxmox.log.filter((l) => l.method === 'POST').length).toBe(before)
})
test('a protected machine needs its name', async () => {
  await act_('host-core', 'Force stop'); expect(texts()).toContain('This machine is protected')
  expect(button('hold to force stop').props['isEnabled']).toBe(false)
  await press('hold to force stop'); expect(sent('/104/status/')).toBe(0)
  await type('Type host-core to unlock', 'host-core'); await settle()
  await press('hold to force stop'); await until('done.', 8000); expect(sent('/104/status/stop')).toBe(1)
  await press('Back'); await press('Back')
})
test('after Face ID is cancelled the name must be typed again', async () => {
  await press('host-core'); await until('Wrong machine?'); await press('Start'); phone.auth = 'cancelled'
  await type('Type host-core to unlock', 'host-core'); await settle(); await press('hold to start')
  expect(button('hold to start').props['isEnabled']).toBe(false); phone.auth = 'ok'
  await press('Back'); await press('Back')
})
test('leaving the page while holding sends nothing', async () => {
  await act_('host-b', 'Reboot')
  const hold = button('hold to reboot').props['gestureRecognizers'][0]
  await act(async () => { hold.onLongPress({ state: 1 }, nativeView) })
  await press('Back'); await settle(1300)
  expect(sent('/101/status/')).toBe(0); await press('Back')
})
test('leaving during Face ID sends nothing', async () => {
  await act_('host-b', 'Reboot')
  let answer = (_: 'ok') => {}; phone.ask = new Promise((resolve) => { answer = resolve })
  await press('hold to reboot'); await press('Back'); await act(async () => { answer('ok') }); await settle(200); phone.ask = undefined
  expect(sent('/101/status/')).toBe(0); await press('Back'); await settle(200)
})
test('a running action is shown and cannot be sent again after leaving', async () => {
  proxmox.setTaskMs(1200)
  await act_('host-b', 'Reboot'); await press('hold to reboot'); await until('in progress'); await press('Back')
  await until('in progress'); expect(() => button('Reboot')).toThrow(); expect(() => button('Force stop')).toThrow()
  await until('done', 9000); expect(sent('/101/status/reboot')).toBe(1); await until('running'); button('Force stop')
  proxmox.setTaskMs(30); await press('Back')
}, 15000)
test('an action opened before the Proxmox connection changed is refused', async () => {
  await act_('host-b', 'Reboot'); const before = sent('/101/status/')
  await act(async () => { await store.saveExtension('proxmox', { baseURL: `http://localhost:${new URL(proxmox.url).port}`, tokenId: FAKE_TOKEN_ID, tokenSecret: FAKE_TOKEN_SECRET, protectedTags: 'critical' }) })
  await press('hold to reboot'); await until('The connection was changed'); expect(sent('/101/status/')).toBe(before)
  await press('Back'); await press('Back')
})
test('a notification opens Alerts from any page', async () => {
  await press('host-a'); phone.openedFromNotification = true
  await act(async () => { phone.onOpened?.() }); await settle(); await until('MemoryAlmostFull')
  expect(button('alerts').props['isSelected']).toBe(true); await press('fleet'); await until('host-a')
})
test('a machine Grafana does not know can be found and controlled', async () => {
  await until('running ·'); await press('Proxmox VE'); await until('work-vm'); await type('Search machines', 'work'); await settle()
  expect(() => button('host-a')).toThrow(); await press('work-vm'); await until('No Grafana host is matched')
  expect(texts()).toContain('62%'); await press('Shut down'); await press('hold to shut down'); await until('done.', 8000)
  expect(sent('/300/status/shutdown')).toBe(1); await press('Back'); await until('stopped'); button('Start'); await press('Back'); await press('Back')
})
test('its page leads to the Grafana host with the same name', async () => {
  await press('Proxmox VE'); await press('host-a'); await until('Open host-a'); await press('Open host-a'); await until('root disk')
  await press('Back'); await press('Back'); await press('Back')
})
test('fleet shows every machine: a way to the buttons, and those Grafana does not know', async () => {
  await until('more in proxmox ve'); button('work-vm')
  await press('Controls for host-a'); await until('hardware'); button('Reboot'); button('Force stop')
  for (const text of ['Network', 'before-upgrade', '64GB on local-lvm', 'vlan 20']) expect(texts().toLowerCase()).toContain(text.toLowerCase())
  expect(texts()).not.toContain('cdrom'); await press('Back'); await until('average cpu')
})
test('fleet search finds machines only Proxmox knows', async () => {
  await type('Search machines', 'work'); await settle(); button('work-vm'); expect(texts()).not.toContain('No machine is called'); expect(() => button('host-a')).toThrow()
  await type('Search machines', 'nothing'); await settle(); expect(texts()).toContain('No machine is called'); await type('Search machines', ''); await settle()
})
test('the server itself shows what runs on it, and has no buttons of its own', async () => {
  await press('node-a'); await until('root disk'); button('work-vm'); button('host-core'); expect(() => button('Reboot')).toThrow(); expect(texts()).toContain('looks like a Proxmox VE server')
  await press('work-vm'); await until('hardware'); await press('Back'); await press('Back')
})
test('a token that may only look: locked buttons that say how to unlock them, and nothing is sent', async () => {
  const before = proxmox.log.filter((l) => l.method === 'POST').length
  proxmox.setViewOnly(true); await press('host-b'); await until('Locked.')
  for (const action of ['Reboot', 'Shut down', 'Force stop']) button(`${action}, locked`)
  await press('Reboot, locked'); await until('pveum acl modify /vms/101 '); expect(texts()).not.toContain(FAKE_TOKEN_SECRET)
  await press('Copy commands'); expect(phone.copied).toContain(`--tokens '${FAKE_TOKEN_ID}'`)
  // Allowed on the other side: the open page notices, and the buttons work.
  proxmox.setViewOnly(false); await act(async () => { store.setRefreshSeconds(10); store.setRefreshSeconds(30) }); await until('unlocked.')
  await press('Back to the machine'); await until('Force stop'); await settle(200); await press('Reboot'); await until('hold to reboot')
  expect(proxmox.log.filter((l) => l.method === 'POST').length).toBe(before); await press('Back'); await press('Back')
})
test('one unlocked machine among locked ones works', async () => {
  proxmox.setViewOnly(true); await press('Controls for host-a'); await until('hardware'); await settle(200); await press('Reboot'); await until('hold to reboot')
  // Settings still offers the way to the others.
  await press('Back'); await press('Back'); await press('settings'); await press('Proxmox VE'); await until('1 of 7')
  await press('Reboot, stop and start'); await until('6 of your 7 machines'); await until('pveum acl modify /vms ')
  proxmox.setViewOnly(false); await press('Back'); await press('Back'); await press('Back'); await settle(200)
})
test('a new token shows its own rights at once, not those of the old one', async () => {
  proxmox.setViewOnly(true); await press('settings'); await press('Proxmox VE'); await until('of 7')
  proxmox.setViewOnly(false); await press('Save'); await until('unlocked'); await press('Back'); await press('Back')
})
test('a failed task says so', async () => {
  await act_('host-stuck', 'Shut down'); await press('hold to shut down'); await until('it failed.', 8000)
  await press('Back'); await press('Wrong machine?'); await until('Match by name'); await press('Back'); await press('Back')
})
test('services: pair a machine, restart one, and see a failure as a failure', async () => {
  const posts = () => helper.log.filter((l) => l.method === 'POST').length
  await press('settings'); await until('Restart named services'); await press('Services'); await type('Pairing lines', helper.pairing); await press('Connect')
  await until('1 machine, 6 services'); await until('paired'); expect(texts()).toContain('host-b'); expect(texts()).not.toContain('000102030405')
  await press('Back'); await press('Back'); await press('host-b'); await until('plex'); await press('plex'); await until('docker on host-b')
  await press('Restart'); await until('plex on host-b'); await press('hold to restart'); await until('done.', 8000); expect(posts()).toBe(1)
  await press('Back'); await press('Back'); await press('backup'); await press('Start again'); await press('hold to start again'); await until('it failed.', 8000)
  await press('Back'); await press('Back'); await press('nextcloud'); await until('Protected'); await press('Back'); await press('Back')
}, 20000)
test('history lists what was done, newest first, with the real result', async () => {
  await press('settings'); await press('History'); await until('today')
  const lines = texts(); expect(lines.indexOf('Start again backup on host-b')).toBeGreaterThan(-1)
  expect(lines.indexOf('Start again backup on host-b')).toBeLessThan(lines.indexOf('Restart plex on host-b'))
  expect(lines).toContain('Force stop host-core'); expect(lines).toContain('failed'); await press('Back'); await press('Back')
})
test('removing the last paired machine turns the extension off', async () => {
  await press('settings'); await press('Services'); await until('paired'); await press('Remove'); await settle()
  expect(store.getState().extensions['services']).toBeUndefined(); expect([...phone.secrets.keys()].some((k) => k.includes('services'))).toBe(false)
  await press('Back'); await press('Back')
})
test('favourites come first and are kept', async () => {
  await press('host-stuck'); await until('cores'); await press('Add host-stuck to favourites'); await press('Back')
  const lines = texts(); expect(lines.indexOf('host-stuck')).toBeLessThan(lines.indexOf('host-a')); expect(lines.indexOf('host-c')).toBeLessThan(lines.indexOf('host-stuck'))
  await press('boards'); await press('Service overview'); await until('Error budget'); await press('Add Service overview to favourites'); await press('Back'); await until('favourites'); await press('fleet')
})
test('holding a chart reads values at that time', async () => {
  await press('host-a'); await until('root disk'); await until('now')
  const chart = all('ChartView').find((n) => n.props['onScrub'] && String(n.props['label']).startsWith('CPU')); const before = texts()
  const drawn = () => all('ChartView').flatMap((n) => [n.props['lines'], n.props['rules']]); const lines = drawn()
  await act(async () => { chart?.props['onScrub'](0.25) }); expect(texts()).not.toBe(before); expect(texts()).toMatch(/\d\d:\d\d  \d+(\.\d)?%/)
  // The same lists as before: new ones would draw every line again for each move of the finger.
  expect(drawn().every((list, i) => list === lines[i])).toBe(true); expect(lines.length).toBeGreaterThan(8)
  await act(async () => { chart?.props['onScrub'](undefined) }); expect(texts()).not.toMatch(/\d\d:\d\d  \d+/); await press('Back')
})
test('nothing goes to a Tailscale address over http while Tailscale is off', async () => {
  const real = globalThis.fetch; let sent = 0
  globalThis.fetch = (async () => { sent++; return new Response('{}') }) as unknown as typeof fetch
  try {
    const error = await store.saveExtension('hermes', { baseURL: 'http://100.64.0.0:9900', token: 'x' }).catch((e: Error) => e)
    expect((error as Error).message).toContain('Tailscale is off'); expect(sent).toBe(0)
  } finally { globalThis.fetch = real }
})
test('triage: from an alert to Hermes and back with the answer', async () => {
  await press('alerts'); await press('MemoryAlmostFull'); await press('Let Hermes look into alerts')
  await type('Address', hermes.address); await type('Token', 'wrong'); await press('Connect'); await until('does not accept this token')
  await type('Token', FAKE_HERMES_TOKEN); await press('Connect'); await until('Connected to argus'); expect(() => button('Show its machines')).toThrow()
  await press('Back'); await press('Ask Hermes to look into it'); await until('looking into it'); expect(() => button('Ask')).toThrow()
  await until('Verdict: can wait'); expect(hermes.questions.length).toBe(1); expect(hermes.questions[0]).toContain('MemoryAlmostFull')
  // The answer belongs to this alert, and is still there after leaving.
  await press('Back'); await press('BackupAge'); await until('told to change nothing'); await press('Back'); await press('MemoryAlmostFull'); await until('Verdict: can wait')
  hermes.setMode('fail'); await press('Ask again'); await until('no answer'); await until('ran out of time'); await press('Back')
  await press('fleet'); await until('host-a'); expect(texts()).not.toContain('Hermes')
}, 20000)
test('a tapped notification brings the new alert, also when Alerts is already open', async () => {
  await press('alerts'); await until('MemoryAlmostFull'); expect(texts()).not.toContain('JustNow')
  await fetch(`http://localhost:${grafana.port}/ctl/alert?name=JustNow`)
  phone.openedFromNotification = true; await act(async () => { phone.onOpened?.() }); await until('JustNow'); expect(phone.seen).toContain('JustNow')
})
test('a request that hangs is not joined, and its late answer does not replace a newer one', async () => {
  const { expireAnswers } = await import('../../src/state/hooks')
  const real = globalThis.fetch; const now = Date.now; const held: (() => void)[] = []; const signals: { body: string; signal: AbortSignal }[] = []
  await press('fleet'); await until('average cpu')
  globalThis.fetch = (async (url: string, options: RequestInit) => {
    signals.push({ body: `${url} ${String(options.body)}`, signal: options.signal as AbortSignal })
    // Answered now, but it arrives only when it is let go.
    const answer = await real(url, options); await new Promise<void>((resolve) => { held.push(resolve) }); return answer
  }) as typeof fetch
  try {
    await act(async () => { expireAnswers() }); await settle(200); globalThis.fetch = real
    await fetch(`http://localhost:${grafana.port}/ctl/alert?name=Later`)
    Date.now = () => now() + 4000
    await press('alerts'); await until('Later')
    // Only Fleet wanted the temperatures, and it is gone. The dock still waits for its alerts.
    expect(signals.find((s) => s.body.includes('hwmon'))?.signal.aborted).toBe(true); expect(signals.find((s) => s.body.includes('/rules'))?.signal.aborted).toBe(false)
    await act(async () => { for (const letGo of held) letGo() }); await settle(200); expect(texts()).toContain('Later')
    await press('fleet'); await press('alerts'); expect(texts()).toContain('Later')
  } finally { globalThis.fetch = real; Date.now = now }
  await press('fleet'); await until('average cpu')
})
test('sign out returns to setup and leaves no secret', async () => {
  await press('settings'); await until('Sign out'); await press('Sign out'); await press('Yes, sign out')
  expect(texts()).toContain('your machines, in your pocket.'); expect(phone.secrets.size).toBe(0)
  expect(phone.watching).toBeUndefined()
})
test('demo: the whole app with no server, and starting a machine brings it back up', async () => {
  const before = proxmox.log.length
  await press('Look around with example data'); await until('host-c is down.'); await until('Proxmox VE')
  await press('host-c'); await until('Wrong machine?'); await press('Start'); await press('hold to start'); await until('done.', 9000)
  await press('Back'); await press('Back'); await act(async () => { store.setRefreshSeconds(10); store.setRefreshSeconds(30) }); await until('things need you.')
  expect(proxmox.log.length).toBe(before); expect(phone.watching).toBeUndefined(); expect(phone.widget).toBeUndefined()
  await press('settings'); await until('This is example data'); expect(texts()).toContain('example data'); await press('Sign out'); await press('Yes, sign out'); expect(phone.secrets.size).toBe(0); expect(store.getState().triage).toEqual({})
}, 20000)
test('when Grafana is gone, the last answer is shown with its age', async () => {
  await type('Grafana address', `http://localhost:${grafana.port}`); await type('Service account token', FAKE_GRAFANA_TOKEN); await press('Connect'); await until('host-c is down.')
  grafana.stop(true)
  // A fresh start of the app, with only what is on the phone.
  await act(async () => { store.reload() }); await until('Showing', 8000); expect(texts()).toContain('host-stuck')
  await press('alerts'); await until('Showing'); expect(texts()).not.toContain('all clear')
}, 15000)
