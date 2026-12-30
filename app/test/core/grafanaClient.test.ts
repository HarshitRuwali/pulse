import { describe, expect, test } from 'bun:test'
import { GrafanaError } from '../../src/core/errors'
import { createGrafanaClient, promString, regexEscape } from '../../src/core/grafanaClient'
import { AbortError, isAbort, NetworkError, type HttpRequest, type Transport } from '../../src/core/http'

const token = 'example-token'
const settings = {
  baseURL: 'https://grafana.example.com/grafana', hostLabel: 'host',
  prometheusUID: 'example-prom', lokiUID: 'example-loki',
}

function stub(answer: (request: HttpRequest) => [number, string]) {
  const requests: HttpRequest[] = []
  const transport: Transport = async (request) => {
    requests.push(request)
    const [status, body] = answer(request)
    return { status, body }
  }
  return { requests, client: createGrafanaClient(settings, token, transport) }
}

const field = (request: HttpRequest, name: string) => new URLSearchParams(request.body ?? '').get(name)

const vector = (samples: [string, string][]) => JSON.stringify({
  status: 'success',
  data: { resultType: 'vector', result: samples.map(([host, v]) => ({ metric: { host }, value: [1700000000, v] })) },
})

async function failure(promise: Promise<unknown>): Promise<GrafanaError> {
  const error = await promise.then(() => undefined, (e: unknown) => e)
  if (!(error instanceof GrafanaError)) throw new Error(`expected a GrafanaError, got ${String(error)}`)
  return error
}

describe('network', () => {
  test('bearer header and no token in the URL', async () => {
    const { client, requests } = stub((r) =>
      r.url.endsWith('/api/health') ? [200, '{"version":"11.0.0"}'] : [200, '[]'])
    expect(await client.checkConnection()).toBe('11.0.0')
    expect(requests.length).toBe(2)
    for (const request of requests) {
      expect(request.headers['Authorization']).toBe(`Bearer ${token}`)
      expect(request.url).not.toContain(token)
      expect(request.url.startsWith('https://grafana.example.com/grafana/api/')).toBe(true)
    }
  })

  test('unauthorized', async () => {
    for (const status of [401, 403]) {
      const { client } = stub(() => [status, '{}'])
      expect((await failure(client.alerts())).kind).toBe('unauthorized')
    }
  })

  test('a Prometheus error body becomes a query error', async () => {
    const { client } = stub(() => [400, '{"status":"error","error":"bad query"}'])
    const error = await failure(client.promInstant('up{'))
    expect([error.kind, error.message]).toEqual(['query', 'Query failed: bad query'])
  })

  test('a missing datasource is named as such', async () => {
    const { client } = stub(() => [404, '{"message":"Data source not found"}'])
    expect((await failure(client.promInstant('up'))).kind).toBe('datasourceMissing')
  })

  test('a plain 404 stays an HTTP error', async () => {
    const { client } = stub(() => [404, '404 page not found'])
    const error = await failure(client.promInstant('up'))
    expect([error.kind, error.status, error.message])
      .toEqual(['http', 404, 'Grafana answered HTTP 404. 404 page not found'])
  })

  test('Loki plain text 400 becomes a query error', async () => {
    const { client } = stub(() => [400, 'parse error at line 1'])
    const error = await failure(client.lokiRange('{', 0, 1, 10))
    expect(error.message).toBe('Query failed: parse error at line 1')
  })

  test('encodes seconds, nanoseconds and path segments', async () => {
    const { client, requests } = stub(() => [200, '{"data":{"resultType":"streams","result":[]}}'])
    await client.lokiRange('{host="a b"}', 1700000000123, 1800000000007, 50)
    const url = new URL(requests[0]?.url ?? '')
    expect(url.searchParams.get('start')).toBe('1700000000123000000')
    expect(url.searchParams.get('end')).toBe('1800000000007000000')
    expect(url.searchParams.get('query')).toBe('{host="a b"}')
    expect(url.searchParams.get('direction')).toBe('backward')

    const prom = stub(() => [200, '{"data":{"resultType":"matrix","result":[]}}'])
    await prom.client.promRange('a+b&c', 1700000000123, 1700003600000, 30, undefined)
    const sent = prom.requests[0]
    expect(sent?.method).toBe('POST')
    expect(sent?.headers['Content-Type']).toBe('application/x-www-form-urlencoded')
    expect(sent?.body).toBe('query=a%2Bb%26c&start=1700000000.123&end=1700003600.000&step=30')

    const values = stub(() => [200, '{"data":["x"]}'])
    expect(await values.client.promLabelValues('a/b', 'up{x="(1)"}')).toEqual(['x'])
    expect(values.requests[0]?.url).toContain('/api/v1/label/a%2Fb/values?match%5B%5D=up%7Bx%3D%22%281%29%22%7D')
  })

  test('datasources fall back to frontend settings', async () => {
    const { client, requests } = stub((r) => r.url.endsWith('/api/datasources')
      ? [403, '{}']
      : [200, '{"datasources":{"Metrics":{"uid":"example-prom","type":"prometheus"}}}'])
    expect((await client.discoverDatasources()).map((d) => d.uid)).toEqual(['example-prom'])
    expect(requests.at(-1)?.url).toBe('https://grafana.example.com/grafana/api/frontend/settings')
  })

  test('a network failure is a transport error', async () => {
    const client = createGrafanaClient(settings, token, async () => { throw new NetworkError('offline') })
    const error = await failure(client.alerts())
    expect([error.kind, error.message]).toEqual(['transport', 'offline'])
  })

  test('query text helpers', () => {
    expect(promString('host-a')).toBe('"host-a"')
    expect(promString('a"b\\c')).toBe('"a\\"b\\\\c"')
    expect(regexEscape('a.b(c)')).toBe('a\\.b\\(c\\)')
  })
})

const fleet = (r: HttpRequest): [number, string] => {
  const query = field(r, 'query') ?? ''
  if (query.includes('last_over_time(node_uname_info') && !query.includes('nodename')) {
    return [200, vector([['host-a', '1'], ['host-b', '1'], ['host-c', '1']])]
  }
  if (query === 'max by (host) (node_uname_info)') return [200, vector([['host-a', '1'], ['host-b', '1']])]
  // Any other up query gets no answer, which would leave host-b up.
  if (query === 'max by (host) (up{host!=""})') {
    return [200, vector([['host-a', '1'], ['host-b', '0'], ['host-c', '0']])]
  }
  return [200, vector([])]
}

describe('hosts', () => {
  test('up needs node_exporter and one live target', async () => {
    const hosts = await stub(fleet).client.hosts()
    expect(hosts.map((h) => h.name)).toEqual(['host-a', 'host-b', 'host-c'])
    expect(hosts.map((h) => h.isUp)).toEqual([true, false, false])
  })

  test('failing side queries do not fail the list', async () => {
    const { client } = stub((r) => {
      const query = field(r, 'query') ?? ''
      return query.includes('last_over_time(node_uname_info') && !query.includes('nodename')
        ? [200, vector([['host-a', '1']])]
        : [500, 'no']
    })
    const [host] = await client.hosts()
    expect(host).toEqual({ name: 'host-a', isUp: false, extraLabels: {}, isRemembered: false })
  })

  test('without the presence query only up == 1 counts', async () => {
    const { client } = stub((r) =>
      field(r, 'query') === 'max by (host) (node_uname_info)' ? [500, 'no'] : fleet(r))
    expect((await client.hosts()).map((h) => h.isUp)).toEqual([true, false, false])
  })

  test('a failing first query fails the list', async () => {
    const { client } = stub(() => [500, 'no'])
    expect((await failure(client.hosts())).kind).toBe('http')
  })

  for (const [kind, transport] of [
    ['honouring the signal', ((r) => new Promise((_, reject) => {
      r.signal?.addEventListener('abort', () => reject(new AbortError()))
    })) satisfies Transport],
    ['rejecting with its own error', ((r) => new Promise((_, reject) => {
      r.signal?.addEventListener('abort', () => reject(new NetworkError('closed')))
    })) satisfies Transport],
    ['ignoring the signal', (() => new Promise(() => {})) satisfies Transport],
  ] as const) {
    test(`abort during hosts(), transport ${kind}`, async () => {
      const controller = new AbortController()
      const pending = createGrafanaClient(settings, token, transport).hosts(controller.signal)
      controller.abort()
      const error = await pending.then(() => undefined, (e: unknown) => e)
      expect(isAbort(error)).toBe(true)
      expect(error).not.toBeInstanceOf(GrafanaError)
    })
  }

  test('abort while only side queries are pending', async () => {
    const controller = new AbortController()
    const client = createGrafanaClient(settings, token, async (r) => {
      const query = field(r, 'query') ?? ''
      if (query.includes('max_over_time') && !query.includes('nodename')) return { status: 200, body: vector([]) }
      return new Promise(() => {})
    })
    const pending = client.hosts(controller.signal)
    setTimeout(() => controller.abort(), 5)
    expect(isAbort(await pending.then(() => undefined, (e: unknown) => e))).toBe(true)
  })

  test('an already aborted signal sends nothing', async () => {
    const { client, requests } = stub(fleet)
    const controller = new AbortController()
    controller.abort()
    expect(isAbort(await client.hosts(controller.signal).catch((e: unknown) => e))).toBe(true)
    expect(requests.length).toBe(0)
  })
})

describe('silences', () => {
  const alert = { id: 'x', name: 'HostDown', state: 'firing' as const, labels: { alertname: 'HostDown', host: 'host-c' }, annotations: {} }
  const endsAt = 1_800_000_000_000
  const stored = JSON.stringify({ status: 'success', data: { silences: [{ id: 'sil-1', matchers: [{ name: 'host', value: 'host-c', isRegex: false }], startsAt: '2026-12-23T12:00:00Z', endsAt: '2026-12-23T13:00:00Z', comment: 'from Pulse', createdBy: 'Pulse' }] } })

  test('create, list and delete use the Alertmanager proxy with JSON', async () => {
    const { client, requests } = stub((r) => r.method === 'DELETE' ? [200, '{"status":"success","data":{"silences":[]}}'] : [200, stored])
    const made = await client.silence(alert, endsAt)
    expect(made.id).toBe('sil-1')
    const post = requests[0]!
    expect(post.method).toBe('POST')
    expect(post.url.endsWith('/api/v1/alertmanager')).toBe(true)
    expect(post.headers['Content-Type']).toBe('application/json')
    const body = JSON.parse(post.body ?? '{}') as { matchers: unknown[]; endsAt: string }
    expect(body.matchers).toEqual([{ name: 'alertname', value: 'HostDown', isRegex: false }, { name: 'host', value: 'host-c', isRegex: false }])
    expect(body.endsAt).toBe(new Date(endsAt).toISOString())
    expect((await client.silences()).map((s) => s.id)).toEqual(['sil-1'])
    await client.unsilence('sil-1')
    expect(requests.at(-1)?.method).toBe('DELETE')
    expect(requests.at(-1)?.url.endsWith('/api/v1/alertmanager/sil-1')).toBe(true)
  })

  test('a refused token says Editor, not Viewer', async () => {
    const { client } = stub(() => [403, '{}'])
    await expect(client.silence(alert, endsAt)).rejects.toThrow('Editor')
    await expect(client.unsilence('sil-1')).rejects.toThrow('Editor')
  })
})
