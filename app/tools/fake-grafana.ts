// A stand-in Grafana for UI tests, demos and screenshots:
// `bun tools/fake-grafana.ts [port]`. Loopback only, plain http, invented data.
// /ctl/set?host=host-b&up=0 changes a machine; /ctl/alert?name=X adds an alert; /ctl/log lists the requests.

export const FAKE_GRAFANA_TOKEN = 'example-token'

interface Machine { name: string; cpu: number; mem: number; disk: number; heat?: number; days: number; cores: number; up: boolean; silent?: boolean }
const machines = (): Machine[] => [
  { name: 'host-a', cpu: 38, mem: 62, disk: 41, heat: 52, days: 24, cores: 8, up: true },
  { name: 'host-b', cpu: 12, mem: 34, disk: 78, days: 24, cores: 2, up: true },
  { name: 'host-c', cpu: 0, mem: 0, disk: 0, days: 0, cores: 4, up: false },
  { name: 'host-core', cpu: 22, mem: 47, disk: 18, heat: 47, days: 61, cores: 4, up: true },
  { name: 'host-paused', cpu: 4, mem: 21, disk: 33, days: 3, cores: 2, up: true },
  { name: 'host-stuck', cpu: 81, mem: 93, disk: 67, heat: 71, days: 9, cores: 16, up: true },
]

/** Smooth and repeatable, so two reloads of the same minute agree. */
function wave(seed: string, base: number, at: number): number {
  let s = 0
  for (const c of seed) s = (s * 31 + c.charCodeAt(0)) % 997
  const t = at / 60
  const v = base + Math.sin(t / 7 + s) * base * 0.18 + Math.sin(t / 2.3 + s * 2) * base * 0.09 + Math.sin(t / 0.9 + s * 3) * base * 0.05
  return Math.max(0, v)
}

export function startFakeGrafana(port = 3000) {
  const all = machines()
  const log: string[] = []
  const extra: string[] = []
  const alert = (name: string, state: string, labels: Record<string, string>, summary: string, minutes: number) => ({
    labels: { alertname: name, ...labels }, annotations: summary ? { summary, runbook_url: 'https://example.com/runbook' } : {},
    state, activeAt: new Date(Date.now() - minutes * 60_000).toISOString(), value: '',
  })

  /** One value per series for a query at a time, by the metric it names. */
  function answer(query: string, at: number): { metric: Record<string, string>; value: number }[] {
    const picked = /host="([^"]+)"/.exec(query)?.[1]
    const isKnown = query.includes('_over_time(node_uname_info')
    const some = all.filter((m) => !m.silent && (picked === undefined || m.name === picked))
    const live = some.filter((m) => m.up)
    const each = (list: Machine[], value: (m: Machine) => number) => list.map((m) => ({ metric: { host: m.name }, value: value(m) }))
    if (query.includes('node_uname_info')) {
      return (isKnown ? some : live).map((m) => ({
        metric: { host: m.name, ...(query.includes('nodename') ? { nodename: m.name, release: '7.0.0-example', os: 'linux' } : {}) }, value: 1,
      }))
    }
    if (query.includes('(up{')) return each(some, (m) => (m.up ? 1 : 0))
    if (query.startsWith('count by')) return each(live, (m) => m.cores)
    if (query.includes('node_cpu_seconds')) return each(live, (m) => Math.min(100, wave(m.name, m.cpu, at)))
    if (query.includes('MemAvailable')) return each(live, (m) => Math.min(100, m.mem + wave(`${m.name}m`, 3, at)))
    if (query.includes('node_filesystem')) return each(live, (m) => m.disk)
    if (query.includes('node_network_receive')) return each(live.slice(0, 1), (m) => wave(`${m.name}rx`, 2_400_000, at))
    if (query.includes('node_network_transmit')) return each(live.slice(0, 1), (m) => wave(`${m.name}tx`, 900_000, at))
    if (query.includes('node_load')) return each(live, (m) => wave(`${m.name}${query.slice(0, 11)}`, (m.cpu / 100) * m.cores, at))
    if (query.includes('node_boot_time')) return each(live, (m) => m.days * 86_400 + 7200)
    if (query.includes('hwmon_temp')) return live.filter((m) => m.heat !== undefined).map((m) => ({ metric: { host: m.name }, value: m.heat ?? 0 }))
    if (query.startsWith('example_requests')) {
      return ['web', 'api', 'jobs'].map((job, i) => ({ metric: { job }, value: wave(job, 120 / (i + 1), at) }))
    }
    if (query.startsWith('example_single')) return [{ metric: {}, value: 42 }]
    return []
  }
  const ok = (data: unknown) => Response.json({ status: 'success', data })
  const prom = (type: string, result: unknown) => ok({ resultType: type, result })

  const thresholds = { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'orange', value: 60 }, { color: 'red', value: 110 }] }
  const variable = (name: string, query: string, extra: object = {}) => ({
    type: 'query', name, query, current: { value: `saved-${name}` }, options: [], ...extra,
  })
  const board = {
    uid: 'example-overview', title: 'Service overview', tags: ['services'],
    templating: { list: [variable('site', 'label_values(site)'), variable('service', 'label_values(example{site="$site"}, service)', { multi: true, includeAll: true })] },
    panels: [
      { id: 1, type: 'timeseries', title: 'Requests', gridPos: { x: 0, y: 0 }, fieldConfig: { defaults: { unit: 'short', thresholds } }, targets: [{ refId: 'A', expr: 'example_requests{site="$site"}', legendFormat: '{{job}}' }] },
      { id: 2, type: 'stat', title: 'Error budget', gridPos: { x: 0, y: 8 }, fieldConfig: { defaults: { unit: 'percent', thresholds: { mode: 'percentage', steps: thresholds.steps } } }, targets: [{ refId: 'A', expr: 'example_single' }] },
      { id: 3, type: 'gauge', title: 'By job', gridPos: { x: 0, y: 16 }, fieldConfig: { defaults: { min: 0, max: 160, thresholds } }, targets: [{ refId: 'A', expr: 'example_requests', legendFormat: '{{job}}' }] },
      { id: 4, type: 'row', title: 'Other sources', gridPos: { x: 0, y: 24 }, collapsed: false },
      { id: 5, type: 'timeseries', title: 'From a database', gridPos: { x: 0, y: 25 }, datasource: { type: 'mysql', uid: 'sql' }, targets: [{ refId: 'A', rawSql: 'SELECT 1' }] },
      { id: 6, type: 'geomap', title: 'Map', gridPos: { x: 0, y: 33 } },
      { id: 7, type: 'text', title: 'Notes', gridPos: { x: 0, y: 41 }, options: { content: 'Example data for the demo.' } },
    ],
  }

  async function route(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const path = decodeURIComponent(url.pathname)
    const form = request.method === 'POST' ? new URLSearchParams(await request.text()) : url.searchParams
    log.push(`${path} ${form.get('query') ?? ''}`)
    if (path === '/ctl/log') return Response.json(log)
    if (path === '/ctl/alert') { extra.push(url.searchParams.get('name') ?? 'Extra'); return Response.json({ ok: true }) }
    if (path === '/ctl/set') {
      const machine = all.find((m) => m.name === url.searchParams.get('host'))
      if (machine) { machine.up = url.searchParams.get('up') === '1'; machine.silent = url.searchParams.get('silent') === '1' }
      return Response.json({ ok: machine !== undefined })
    }
    if (path === '/api/health') return Response.json({ version: '13.4.0', database: 'ok' })
    if (request.headers.get('authorization') !== `Bearer ${FAKE_GRAFANA_TOKEN}`) return Response.json({ message: 'Unauthorized' }, { status: 401 })
    if (path === '/api/datasources') {
      return Response.json([
        { uid: 'prom-main', name: 'Metrics', type: 'prometheus', isDefault: true },
        { uid: 'prom-long', name: 'Metrics, long term', type: 'prometheus' }, { uid: 'logs', name: 'Logs', type: 'loki' },
      ])
    }
    if (path === '/api/search') return Response.json([{ uid: board.uid, title: board.title, tags: board.tags, folderTitle: 'Services' }, { uid: 'empty', title: 'Backups', tags: [] }])
    if (path === `/api/dashboards/uid/${board.uid}`) return Response.json({ dashboard: board, meta: { folderTitle: 'Services' } })
    if (path.startsWith('/api/dashboards/')) return Response.json({ dashboard: { uid: 'empty', title: 'Backups', panels: [] }, meta: {} })
    if (path.endsWith('/v1/rules')) {
      const alerts = [
        alert('MemoryAlmostFull', 'Alerting', { host: 'host-stuck', severity: 'critical' }, 'Memory has been above 90% for 10 minutes', 14),
        alert('HostDown', 'Alerting', { host: 'host-c', severity: 'critical' }, 'host-c stopped answering', 47),
        alert('BackupAge', 'NoData', { job: 'backup' }, 'No backup metrics were received', 190),
        alert('DiskFilling', 'Pending', { host: 'host-b' }, 'Root disk is on course to fill in 6 days', 3),
        alert('CertificateExpiry', 'Normal', {}, '', 0),
        ...extra.map((name) => alert(name, 'Alerting', { host: 'host-a' }, 'Added while the app was closed', 1)),
      ]
      const broken = url.searchParams.has('health')
      return ok({ groups: [{ file: 'Fleet', rules: broken
        ? [{ name: 'BackupAge', health: 'nodata', alerts: alerts.slice(2, 3) }]
        : alerts.map((a) => ({ name: a.labels.alertname, health: 'ok', alerts: [a] })) }] })
    }
    if (path.endsWith('/label/site/values')) return ok(['north', 'south'])
    if (path.endsWith('/label/service/values')) return ok(['checkout', 'search', 'login'])
    if (path.includes('/loki/')) {
      const host = /host="([^"]+)"/.exec(form.get('query') ?? '')?.[1] ?? 'host-a'
      const lines = ['level=info msg="request served" status=200 ms=12', 'level=info msg="cache refreshed" 0 errors', 'level=warn msg="slow query" ms=1840', 'level=error msg="upstream refused the connection"', 'level=info msg="worker started"']
      const now = BigInt(Date.now()) * 1_000_000n
      return prom('streams', [{ stream: { host }, values: Array.from({ length: 40 }, (_, i) => [String(now - BigInt(i) * 7_300_000_000n), lines[i % lines.length]]) }])
    }
    if (path.endsWith('/query')) {
      const at = Date.now() / 1000
      return prom('vector', answer(form.get('query') ?? '', at).map(({ metric, value }) => ({ metric, value: [at, String(value)] })))
    }
    if (path.endsWith('/query_range')) {
      const [from, to, step] = ['start', 'end', 'step'].map((k) => Number(form.get(k))) as [number, number, number]
      const lines = new Map<string, { metric: Record<string, string>; values: [number, string][] }>()
      for (let at = from; at <= to; at += step) {
        for (const { metric, value } of answer(form.get('query') ?? '', at)) {
          const key = JSON.stringify(metric)
          const line = lines.get(key) ?? { metric, values: [] }
          line.values.push([at, String(value)])
          lines.set(key, line)
        }
      }
      return prom('matrix', [...lines.values()])
    }
    return Response.json({ message: 'Not found' }, { status: 404 })
  }
  return Bun.serve({ hostname: '127.0.0.1', port, fetch: route })
}

if (import.meta.main) {
  const server = startFakeGrafana(Number(process.argv[2] ?? 3000))
  console.log(`fake Grafana on http://localhost:${server.port}, token ${FAKE_GRAFANA_TOKEN}`)
}
