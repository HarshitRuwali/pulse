import { nativeView, phone } from './native'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act } from 'react'
import { create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { startFakeGrafana, FAKE_GRAFANA_TOKEN } from '../../tools/fake-grafana'
import { startFakeProxmox, FAKE_TOKEN_ID, FAKE_TOKEN_SECRET } from '../../tools/fake-proxmox'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const grafana = startFakeGrafana(0)
const proxmox = startFakeProxmox(0, 30)
let ui: ReactTestRenderer

const settle = (ms = 60) => act(async () => { await new Promise((resolve) => { setTimeout(resolve, ms) }) })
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
  for (let waited = 0; waited < ms; waited += 50) { if (texts().includes(what)) return; await settle(50) }
  throw new Error(`Never showed "${what}". It shows:\n${texts()}`)
}

beforeAll(async () => {
  const { App } = await import('../../src/App')
  await act(async () => { ui = create(<App />, { createNodeMock: () => nativeView }) })
})
afterAll(async () => { await act(async () => { ui.unmount() }); grafana.stop(true); proxmox.stop() })

test('connects from the first screen', async () => {
  expect(texts()).toContain('your machines, in your pocket.')
  await type('Grafana address', `http://localhost:${grafana.port}`)
  await type('Service account token', FAKE_GRAFANA_TOKEN)
  await press('Connect')
  await until('host-c is down.')
  await until('average cpu')
  expect(phone.secrets.get('grafana-token')).toBe(FAKE_GRAFANA_TOKEN)
})
test('fleet: list layout', async () => { await press('List'); expect(texts()).toContain('host-stuck'); await press('Graphs') })
test('alerts, then one alert, then its machine', async () => {
  await press('alerts'); await until('MemoryAlmostFull'); expect(texts()).toContain('BackupAge')
  await press('MemoryAlmostFull'); await until('severity')
  await press('Open host-stuck'); await until('root disk'); await until('cores')
  await press('Back'); await press('Back')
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
  await press('Connect'); await until('6 machines')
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
  await press('Back'); await press('Back')
})
test('a protected machine needs its name', async () => {
  await act_('host-core', 'Force stop'); expect(texts()).toContain('This machine is protected')
  expect(button('hold to force stop').props['isEnabled']).toBe(false)
  await press('hold to force stop'); expect(sent('/104/status/')).toBe(0)
  await type('Type host-core to unlock', 'host-core'); await settle()
  await press('hold to force stop'); await until('done.', 8000); expect(sent('/104/status/stop')).toBe(1)
  await press('Back'); await press('Back')
})
test('a failed task says so', async () => {
  await act_('host-stuck', 'Shut down'); await press('hold to shut down'); await until('it failed.', 8000)
  await press('Back'); await press('Wrong machine?'); await until('Match by name'); await press('Back'); await press('Back')
})
test('sign out returns to setup and leaves no secret', async () => {
  await press('settings'); await until('Sign out'); await press('Sign out'); await press('Yes, sign out')
  expect(texts()).toContain('your machines, in your pocket.'); expect(phone.secrets.size).toBe(0)
  expect(phone.watching).toBeUndefined()
})
