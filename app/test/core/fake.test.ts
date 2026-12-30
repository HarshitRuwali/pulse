import { afterAll, expect, test } from 'bun:test'
import { groupAlerts } from '../../src/core/alerts'
import { fleetHistory } from '../../src/core/fleet'
import { createGrafanaClient } from '../../src/core/grafanaClient'
import type { Transport } from '../../src/core/http'
import { FAKE_GRAFANA_TOKEN, startFakeGrafana } from '../../tools/fake-grafana'

// The whole client against a real HTTP server, as the phone uses it.
const server = startFakeGrafana(0)
afterAll(() => { server.stop(true) })
const transport: Transport = async ({ url, method, headers, body, signal }) => {
  const r = await fetch(url, { method, headers, ...(body === undefined ? {} : { body }), ...(signal ? { signal } : {}) })
  return { status: r.status, body: await r.text() }
}
const client = (token = FAKE_GRAFANA_TOKEN) =>
  createGrafanaClient({ baseURL: `http://localhost:${server.port}`, hostLabel: 'host', prometheusUID: 'prom-main', lokiUID: 'logs' }, token, transport)

test('reads a fleet over HTTP', async () => {
  const api = client()
  expect(await api.checkConnection()).toBe('13.4.0')
  const hosts = await api.hosts()
  expect(hosts.map((h) => h.name)).toEqual(['host-a', 'host-b', 'host-c', 'host-core', 'host-paused', 'host-stuck', 'node-a'])
  expect(hosts.filter((h) => !h.isUp).map((h) => h.name)).toEqual(['host-c'])
  const history = await fleetHistory(api, 'host', Date.now())
  expect(history.byHost['host-a']?.cpu?.points.length).toBeGreaterThan(50)
  expect(history.byHost['host-b']?.celsius).toBeUndefined()
  const groups = groupAlerts(await api.alerts())
  expect([groups.firing.length, groups.broken.length, groups.pending.length]).toEqual([2, 1, 1])
  expect((await api.dashboard('example-overview')).panels.length).toBeGreaterThan(5)
  expect((await api.lokiRange('{host="host-a"}', 0, Date.now(), 100)).length).toBe(40)
})
test('a wrong token is refused', () => {
  expect(client('nope').checkConnection()).rejects.toThrow()
})
test('silences round trip over HTTP', async () => {
  const api = client()
  const [alert] = await api.alerts()
  expect(await api.silences()).toEqual([])
  const made = await api.silence(alert!, Date.now() + 3_600_000)
  expect(made.id).toBeTruthy()
  expect((await api.silences()).map((s) => s.id)).toEqual([made.id])
  await api.unsilence(made.id)
  expect(await api.silences()).toEqual([])
})
