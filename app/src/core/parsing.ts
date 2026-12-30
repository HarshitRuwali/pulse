// Decoding of Grafana, Prometheus and Loki JSON. Deliberately tolerant:
// one odd element is skipped instead of failing the whole answer.

import { GrafanaError } from './errors'
import {
  int, isObject, list, num, object, objects, own, parseJson, str, stringMap, strings, type JsonObject,
} from './json'
import type {
  AlertInstance, AlertState, Dashboard, DashboardRef, DatasourceRef, LogLine, Panel, PanelKind,
  PanelTarget, Sample, Series, Silence, TemplateVariable, Threshold, TimePoint,
} from './types'

export type PromResult =
  | { type: 'vector'; samples: Sample[] }
  | { type: 'matrix'; series: Series[] }
  | { type: 'scalar'; sample: Sample }

export function jsonObject(body: string): JsonObject {
  const value = parseJson(body)
  if (!isObject(value)) throw new GrafanaError('decoding', 'expected a JSON object')
  return value
}

function jsonArray(body: string): unknown[] {
  const value = parseJson(body)
  if (!Array.isArray(value)) throw new GrafanaError('decoding', 'expected a JSON array')
  return value
}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

// Datasources

interface DatasourceEntry { name: string; body: JsonObject }

export function parseDatasourceList(body: string): DatasourceRef[] {
  const entries = objects(jsonArray(body)).map((e) => ({ name: str(e['name']) ?? '', body: e }))
  return datasources(entries, undefined)
}

export function parseFrontendSettings(body: string): DatasourceRef[] {
  const root = jsonObject(body)
  const map = root['datasources']
  if (!isObject(map)) throw new GrafanaError('decoding', 'no datasources in frontend settings')
  const entries: DatasourceEntry[] = []
  for (const [name, value] of Object.entries(map)) {
    if (isObject(value)) entries.push({ name, body: value })
  }
  return datasources(entries, str(root['defaultDatasource']))
}

/** Prometheus and Loki only, the default datasource first, then by name. */
function datasources(entries: DatasourceEntry[], defaultName: string | undefined): DatasourceRef[] {
  const found: { isDefault: boolean; ref: DatasourceRef }[] = []
  for (const entry of entries) {
    const type = str(entry.body['type'])
    const uid = str(entry.body['uid'])
    if ((type !== 'prometheus' && type !== 'loki') || !uid) continue
    const name = str(entry.body['name']) ?? entry.name
    const isDefault = entry.body['isDefault'] === true || name === defaultName
    found.push({ isDefault, ref: { uid, name, type } })
  }
  found.sort((a, b) =>
    a.isDefault !== b.isDefault ? (a.isDefault ? -1 : 1) : compareText(a.ref.name, b.ref.name))
  return found.map((f) => f.ref)
}

// Prometheus

function promData(body: string): unknown {
  const root = jsonObject(body)
  if (root['status'] === 'error') throw new GrafanaError('query', str(root['error']) ?? 'unknown error')
  if (own(root, 'data') === undefined) throw new GrafanaError('decoding', 'no data field')
  return root['data']
}

// What Swift's Double() accepts, less the non-finite and hex forms; Number()
// alone would read "" as 0.
const DECIMAL = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/

/** A [unixSeconds, "value"] pair. Non-finite values give undefined. */
function point(value: unknown): TimePoint | undefined {
  if (!Array.isArray(value) || value.length !== 2) return undefined
  const seconds = num(value[0])
  const text = str(value[1])
  if (seconds === undefined || text === undefined || !DECIMAL.test(text)) return undefined
  const number = Number(text)
  if (!Number.isFinite(number)) return undefined
  return { date: Math.round(seconds * 1000), value: number }
}

export function parsePromResponse(body: string, hostLabel = 'host'): PromResult {
  const payload = promData(body)
  const type = isObject(payload) ? str(payload['resultType']) : undefined
  if (!isObject(payload) || type === undefined) throw new GrafanaError('decoding', 'no result type')
  switch (type) {
    case 'vector': {
      const samples: Sample[] = []
      for (const entry of objects(payload['result'])) {
        const p = point(entry['value'])
        if (p) samples.push({ labels: stringMap(entry['metric']), value: p.value })
      }
      return { type: 'vector', samples }
    }
    case 'matrix': {
      const series: Series[] = []
      for (const entry of objects(payload['result'])) {
        const points: TimePoint[] = []
        for (const value of list(entry['values'])) {
          const p = point(value)
          if (p) points.push(p)
        }
        if (points.length === 0) continue
        const labels = stringMap(entry['metric'])
        series.push({ name: seriesName(labels, hostLabel), labels, points })
      }
      return { type: 'matrix', series: distinctNames(series, hostLabel) }
    }
    case 'scalar': {
      const p = point(payload['result'])
      return p ? { type: 'scalar', sample: { labels: {}, value: p.value } } : { type: 'vector', samples: [] }
    }
    default:
      throw new GrafanaError('decoding', `unsupported result type ${type}`)
  }
}

export function seriesName(labels: Record<string, string>, hostLabel: string): string {
  return own(labels, hostLabel) || compactLabels(labels, undefined)
}

function compactLabels(labels: Record<string, string>, without: string | undefined): string {
  const keys = Object.keys(labels).filter((k) => k !== '__name__' && k !== without).sort()
  if (keys.length === 0) return 'value'
  return `{${keys.map((k) => `${k}=${own(labels, k) ?? ''}`).join(',')}}`
}

/** Several series of one host would share a name, so add their other labels. */
function distinctNames(series: Series[], hostLabel: string): Series[] {
  const counts = new Map<string, number>()
  for (const line of series) counts.set(line.name, (counts.get(line.name) ?? 0) + 1)
  return series.map((line) =>
    (counts.get(line.name) ?? 0) > 1 && own(line.labels, hostLabel) !== undefined
      ? { ...line, name: `${line.name} ${compactLabels(line.labels, hostLabel)}` }
      : line)
}

export function parseLabelValues(body: string): string[] {
  const values = promData(body)
  if (!Array.isArray(values)) throw new GrafanaError('decoding', 'label values are not a list')
  return strings(values)
}

// Loki

/** Drops terminal colours and other control codes, which show up as litter in a log line. */
function plainText(line: string): string {
  return line.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
}

export function parseLoki(body: string): LogLine[] {
  const payload = promData(body)
  if (!isObject(payload)) throw new GrafanaError('decoding', 'no log data')
  const type = str(payload['resultType'])
  if (type !== undefined && type !== 'streams') {
    throw new GrafanaError('query', 'That query returns numbers, not log lines.')
  }
  const lines: { stamp: string; line: LogLine }[] = []
  for (const stream of objects(payload['result'])) {
    const labels = stringMap(stream['stream'])
    for (const pair of list(stream['values'])) {
      if (!Array.isArray(pair) || pair.length < 2) continue
      const raw = str(pair[0])
      const text = str(pair[1])
      if (raw === undefined || text === undefined || !/^\d+$/.test(raw)) continue
      const stamp = raw.replace(/^0+(?=\d)/, '')
      if (stamp.length > 19) continue
      // Cut as text: nanoseconds do not fit a number exactly.
      const date = Number(stamp.slice(0, -6) || '0')
      lines.push({ stamp, line: { date, line: plainText(text), labels } })
    }
  }
  // Newest first, to the nanosecond.
  lines.sort((a, b) => b.stamp.length - a.stamp.length || compareText(b.stamp, a.stamp))
  return lines.map((l) => l.line)
}

// Alerts

/** Reads one or more answers of the rules endpoint. A rule in several answers counts once. */
export function parseAlertRules(bodies: readonly string[]): AlertInstance[] {
  const found = new Map<string, AlertInstance>()
  for (const body of bodies) {
    const inBody = new Map<string, number>()
    const payload = promData(body)
    if (!isObject(payload)) throw new GrafanaError('decoding', 'no alert data')
    for (const group of objects(payload['groups'])) {
      for (const rule of objects(group['rules'])) {
        const instances = objects(rule['alerts']).map(alertInstance).filter((a) => a.state !== 'normal')
        const health = str(rule['health'])
        // A rule that cannot run may have no instance to say so.
        if (instances.length === 0 && (health === 'error' || health === 'nodata')) {
          instances.push(alertInstance({
            labels: { ...stringMap(rule['labels']), alertname: str(rule['name']) ?? 'Alert', grafana_folder: str(group['file']) ?? '' },
            annotations: { ...stringMap(rule['annotations']), ...(str(rule['lastError']) ? { description: str(rule['lastError']) } : {}) },
            state: health,
          }))
        }
        for (const instance of instances) {
          const count = (inBody.get(instance.id) ?? 0) + 1
          inBody.set(instance.id, count)
          const id = count === 1 ? instance.id : `${instance.id}#${count}`
          found.set(id, { ...instance, id })
        }
      }
    }
  }
  return [...found.values()].sort((a, b) => rank(a.state) - rank(b.state) || compareText(a.name, b.name))
}

/** Grafana's Alertmanager answer, in the shape both the proxy and Alertmanager use. */
export function parseSilences(body: string): Silence[] {
  const payload = parseJson(body)
  const list = isObject(payload) && isObject(payload['data']) ? payload['data']['silences'] : undefined
  if (!Array.isArray(list)) return []
  const found: Silence[] = []
  for (const entry of list) {
    if (!isObject(entry)) continue
    const id = str(entry['id'])
    const startsAt = parseDate(str(entry['startsAt']) ?? '')
    const endsAt = parseDate(str(entry['endsAt']) ?? '')
    if (!id || startsAt === undefined || endsAt === undefined) continue
    const matchers = objects(entry['matchers']).flatMap((m) => {
      const name = str(m['name'])
      const value = str(m['value'])
      return name === undefined || value === undefined ? [] : [{ name, value, isRegex: m['isRegex'] === true }]
    })
    found.push({ id, matchers, startsAt, endsAt, comment: str(entry['comment']) ?? '', createdBy: str(entry['createdBy']) ?? '' })
  }
  return found
}

/**
 * What makes an alert the same one next time. AlertWatch.swift builds the same
 * text; if they differ, alerts seen in the app are announced as new or resolved.
 */
export function alertKey(name: string, labels: Readonly<Record<string, string>>): string {
  return name + Object.keys(labels).sort().map((k) => `${k}=${own(labels, k) ?? ''}`).join(',')
}

function alertInstance(entry: JsonObject): AlertInstance {
  const labels = stringMap(entry['labels'])
  const name = own(labels, 'alertname') ?? 'Alert'
  const activeAt = str(entry['activeAt'])
  const activeSince = activeAt === undefined ? undefined : parseDate(activeAt)
  const value = str(entry['value'])
  return {
    id: alertKey(name, labels),
    name,
    state: alertState(str(entry['state']) ?? ''),
    labels,
    annotations: stringMap(entry['annotations']),
    ...(activeSince === undefined ? {} : { activeSince }),
    ...(value ? { value } : {}),
  }
}

function rank(state: AlertState): number {
  return state === 'firing' ? 0 : state === 'pending' ? 1 : 2
}

/** Grafana may add a reason, e.g. "Normal (MissingSeries)"; only the first word counts. */
function alertState(raw: string): AlertState {
  switch (raw.toLowerCase().split(' ').find((w) => w !== '')) {
    case 'alerting':
    case 'firing':
    case 'recovering': return 'firing'
    case 'pending': return 'pending'
    case 'nodata': return 'nodata'
    case 'error': return 'error'
    default: return 'normal'
  }
}

const ISO = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(\.\d*)?(Z|([+-])(\d\d):?(\d\d))$/

/** ISO 8601 with any number of fraction digits, as epoch ms. Grafana's zero time gives undefined. */
export function parseDate(text: string): number | undefined {
  // Parsed by hand: Date.parse differs between engines on long fractions.
  const match = text.startsWith('0001-') ? null : ISO.exec(text)
  if (!match) return undefined
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0] = match.slice(1, 7).map(Number)
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 60) return undefined
  const offset = (match[9] === '-' ? -1 : 1) * (Number(match[10] ?? 0) * 60 + Number(match[11] ?? 0))
  const fraction = Number(`0${match[7] ?? ''}0`)
  return Date.UTC(year, month - 1, day, hour, minute, second) - offset * 60000 + Math.floor(fraction * 1000)
}

// Dashboards

export function parseSearch(body: string): DashboardRef[] {
  const found: DashboardRef[] = []
  for (const entry of objects(jsonArray(body))) {
    const uid = str(entry['uid'])
    if (!uid) continue
    found.push(dashboardRef(uid, str(entry['title']) ?? uid, str(entry['folderTitle']), entry['tags']))
  }
  return found
}

function dashboardRef(uid: string, title: string, folder: string | undefined, tags: unknown): DashboardRef {
  return { uid, title, tags: strings(tags), ...(folder === undefined ? {} : { folder }) }
}

export function parseDashboard(body: string): Dashboard {
  const root = jsonObject(body)
  const board = root['dashboard']
  if (!isObject(board)) throw new GrafanaError('decoding', 'no dashboard in the answer')
  const ref = dashboardRef(
    str(board['uid']) ?? '',
    str(board['title']) ?? 'Dashboard',
    str(object(root['meta'])['folderTitle']),
    board['tags'],
  )
  const variables: TemplateVariable[] = []
  for (const raw of objects(object(board['templating'])['list'])) {
    const found = variable(raw)
    if (found) variables.push(found)
  }
  return { ref, panels: flattenPanels(board), variables }
}

function layoutOrder(panels: JsonObject[]): JsonObject[] {
  return panels
    .map((panel, index) => {
      const grid = object(panel['gridPos'])
      return { y: int(grid['y']) ?? 0, x: int(grid['x']) ?? 0, index, panel }
    })
    .sort((a, b) => a.y - b.y || a.x - b.x || a.index - b.index)
    .map((k) => k.panel)
}

function flattenPanels(board: JsonObject): Panel[] {
  const raw: { panel: JsonObject; row: string | undefined }[] = []
  let rowTitle: string | undefined
  for (const entry of layoutOrder(objects(board['panels']))) {
    if (entry['type'] === 'row') {
      rowTitle = str(entry['title']) ?? ''
      for (const child of layoutOrder(objects(entry['panels']))) raw.push({ panel: child, row: rowTitle })
    } else {
      raw.push({ panel: entry, row: rowTitle })
    }
  }
  // Very old dashboards keep panels in "rows".
  if (raw.length === 0) {
    for (const row of objects(board['rows'])) {
      for (const child of objects(row['panels'])) raw.push({ panel: child, row: str(row['title']) })
    }
  }

  const used = new Set<number>()
  let spare = -1
  return raw.map((item) => {
    let id = int(item.panel['id'])
    if (id === undefined || used.has(id)) id = spare--
    used.add(id)
    return panel(item.panel, id, item.row)
  })
}

function panelKind(type: string): PanelKind {
  switch (type) {
    case 'timeseries':
    case 'graph': return 'timeseries'
    case 'stat':
    case 'singlestat': return 'stat'
    case 'gauge': return 'gauge'
    case 'bargauge': return 'bargauge'
    case 'table':
    case 'table-old': return 'table'
    case 'text': return 'text'
    default: return 'unsupported'
  }
}

function panel(raw: JsonObject, id: number, rowTitle: string | undefined): Panel {
  const defaults = object(object(raw['fieldConfig'])['defaults'])
  const thresholdConfig = object(defaults['thresholds'])
  const thresholds: Threshold[] = []
  for (const step of objects(thresholdConfig['steps'])) {
    const color = str(step['color'])
    if (color === undefined) continue
    const value = num(step['value'])
    thresholds.push(value === undefined ? { color } : { value, color })
  }
  // The base step has no value and sorts first.
  thresholds.sort((a, b) => {
    const x = a.value ?? -Infinity
    const y = b.value ?? -Infinity
    return x < y ? -1 : x > y ? 1 : 0
  })

  const targets: PanelTarget[] = []
  objects(raw['targets']).forEach((target, index) => {
    if (target['hide'] === true) return
    let expr = str(target['expr']) ?? ''
    // An explicit null on the target still overrides the panel's datasource.
    const source = datasource(own(target, 'datasource') !== undefined ? target['datasource'] : raw['datasource'])
    if (expr === '') {
      // Prometheus and Loki targets use expr. A target with only query or
      // rawSql belongs to another datasource, even when it names no type.
      expr = str(target['query']) ?? str(target['rawSql']) ?? ''
      source.type ??= 'unknown'
    }
    if (expr === '') return
    const legendFormat = str(target['legendFormat'])
    targets.push({
      refId: str(target['refId']) ?? `Q${index}`,
      expr,
      ...(legendFormat === undefined ? {} : { legendFormat }),
      ...(source.uid === undefined ? {} : { datasourceUID: source.uid }),
      ...(source.type === undefined ? {} : { datasourceType: source.type }),
    })
  })

  const kind = panelKind(str(raw['type']) ?? '')
  const text = kind === 'text' ? str(object(raw['options'])['content']) ?? str(raw['content']) : undefined
  const unit = str(defaults['unit'])
  const decimals = int(defaults['decimals'])
  const min = num(defaults['min'])
  const max = num(defaults['max'])
  return {
    id,
    title: str(raw['title']) ?? '',
    kind,
    thresholds,
    thresholdsArePercent: thresholdConfig['mode'] === 'percentage',
    targets,
    ...(unit === undefined ? {} : { unit }),
    ...(decimals === undefined ? {} : { decimals }),
    ...(min === undefined ? {} : { min }),
    ...(max === undefined ? {} : { max }),
    ...(text === undefined ? {} : { text }),
    ...(rowTitle === undefined ? {} : { rowTitle }),
  }
}

/** Plain names and variables such as "$datasource" mean the default datasource. */
function datasource(value: unknown): { uid: string | undefined; type: string | undefined } {
  const source = object(value)
  let uid = str(source['uid'])
  if (uid !== undefined && (uid === '' || uid.includes('$') || uid.startsWith('-- '))) uid = undefined
  let type = str(source['type'])
  if (type?.includes('$')) type = undefined
  return { uid, type }
}

function selected(value: unknown): string[] {
  return typeof value === 'string' ? [value] : strings(value)
}

const VARIABLE_TYPES = ['query', 'custom', 'interval', 'constant', 'textbox']

function variable(raw: JsonObject): TemplateVariable | undefined {
  const type = str(raw['type'])
  const name = str(raw['name'])
  if (type === undefined || !VARIABLE_TYPES.includes(type) || !name) return undefined

  const query = str(raw['query']) ?? str(object(raw['query'])['query']) ?? str(raw['definition'])
  let current = selected(object(raw['current'])['value'])

  let options: string[] = []
  for (const option of objects(raw['options'])) {
    const value = selected(option['value'])[0] ?? selected(option['text'])[0]
    if (value !== undefined && value !== '$__all') options.push(value)
  }
  if (options.length === 0 && (type === 'custom' || type === 'interval') && query !== undefined) {
    options = query.split(',').map((part) => {
      const item = part.trim()
      // "label : value" pairs keep the value.
      const separator = type === 'custom' ? item.indexOf(' : ') : -1
      return separator < 0 ? item : item.slice(separator + 3)
    }).filter((item) => item !== '')
  }
  if (current.length === 0 && (type === 'constant' || type === 'textbox') && query) current = [query]

  const label = str(raw['label'])
  return {
    name,
    options,
    current,
    includeAll: raw['includeAll'] === true,
    multi: raw['multi'] === true,
    ...(label === undefined ? {} : { label }),
    ...(query === undefined ? {} : { query }),
  }
}
