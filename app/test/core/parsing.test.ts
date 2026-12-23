import { describe, expect, test } from 'bun:test'
import { GrafanaError } from '../../src/core/errors'
import {
  parseAlertRules, parseDashboard, parseDatasourceList, parseDate, parseFrontendSettings, parseLabelValues,
  parseLoki, parsePromResponse, parseSearch,
} from '../../src/core/parsing'
import alerts from './fixtures/alerts.json'
import dashboard from './fixtures/dashboard.json'
import frontendSettings from './fixtures/frontend_settings.json'
import lokiStreams from './fixtures/loki_streams.json'
import promError from './fixtures/prom_error.json'
import promMatrix from './fixtures/prom_matrix.json'
import promVector from './fixtures/prom_vector.json'

const body = (value: unknown) => JSON.stringify(value)

describe('decoding', () => {
  test('vector', () => {
    const result = parsePromResponse(body(promVector))
    if (result.type !== 'vector') throw new Error('expected a vector')
    expect(result.samples.length).toBe(2)
    expect(result.samples[0]?.labels['host']).toBe('host-a')
    expect(result.samples[1]?.value).toBe(42.5)
  })

  test('matrix skips non-finite and names series', () => {
    const result = parsePromResponse(body(promMatrix))
    if (result.type !== 'matrix') throw new Error('expected a matrix')
    expect(result.series.map((s) => s.name)).toEqual(['host-a', 'host-b {device=eth0}', 'host-b {device=eth1}'])
    expect(result.series[0]?.points.length).toBe(2)
    expect(result.series[0]?.points[0]?.date).toBe(1700000000000)
  })

  test('error response', () => {
    expect(() => parsePromResponse(body(promError))).toThrow('Query failed: parse error: unexpected end of input')
  })

  test('loki newest first', () => {
    const lines = parseLoki(body(lokiStreams))
    expect(lines.map((l) => l.line)).toEqual(['level=error third', 'second', 'level=info first'])
    expect(lines[0]?.labels['job']).toBe('system')
    expect(lines[0]?.date).toBe(1700000020000)
  })

  test('loki orders within a millisecond', () => {
    const lines = parseLoki(body({ data: { result: [{ values: [
      ['1700000000000000001', 'a'], ['1700000000000000002', 'b'],
    ] }] } }))
    expect(lines.map((l) => l.line)).toEqual(['b', 'a'])
  })

  test('loki drops terminal colours and keeps tabs', () => {
    const lines = parseLoki(body({ data: { result: [{ values: [['1700000000000000001', '\u001b[36mINFO\u001b[39m\tok\r']] }] } }))
    expect(lines[0]?.line).toBe('INFO\tok')
  })

  const rules = (...list: object[]) => body({ data: { groups: [{ file: 'Folder', rules: list }] } })

  test('alerts: instances of rules, without the normal ones', () => {
    const found = parseAlertRules([rules({ name: 'r', health: 'ok', alerts: alerts.data.alerts })])
    expect(found.map((a) => [a.name, a.state])).toEqual([['Down', 'firing'], ['Waiting', 'pending'], ['Silent', 'nodata']])
    expect(found[0]?.activeSince).toBe(Date.UTC(2030, 0, 1, 10, 0, 0, 123))
    expect(found[2]?.activeSince).toBeUndefined()
  })

  test('a broken rule with no instance still shows, with its error', () => {
    const [only] = parseAlertRules([rules({ name: 'Bad', health: 'error', lastError: 'no such metric' })])
    expect([only?.name, only?.state, only?.annotations['description']]).toEqual(['Bad', 'error', 'no such metric'])
  })

  test('a rule in both answers counts once; twins in one answer keep unique ids', () => {
    const twin = { labels: { alertname: 'A', a: '1' }, state: 'Alerting' }
    const answer = rules({ name: 'A', health: 'ok', alerts: [twin, twin] })
    const found = parseAlertRules([answer, answer])
    expect(found.length).toBe(2)
    expect(new Set(found.map((a) => a.id)).size).toBe(2)
  })

  test('dates with offsets', () => {
    expect(parseDate('2030-01-01T10:00:00+05:30')).toBe(Date.UTC(2030, 0, 1, 4, 30))
    expect(parseDate('yesterday')).toBeUndefined()
  })

  test('dashboard panels', () => {
    const found = parseDashboard(body(dashboard))
    expect(found.ref.uid).toBe('example-dash')
    expect(found.ref.folder).toBe('Example folder')
    expect(found.panels.map((p) => p.title)).toEqual(['CPU', '', 'Note', 'Logs', 'First child', 'Second child'])
    expect(new Set(found.panels.map((p) => p.id)).size).toBe(found.panels.length)
    const [cpu, odd, note, logs, child] = found.panels
    expect(cpu?.kind).toBe('timeseries')
    expect(cpu?.unit).toBe('percent')
    expect(cpu?.thresholds.length).toBe(2)
    expect(cpu?.thresholds[0]?.value).toBeUndefined()
    expect(cpu?.thresholdsArePercent).toBe(true)
    expect(note?.thresholdsArePercent).toBe(false)
    expect(cpu?.targets.length).toBe(1)
    expect(cpu?.targets[0]?.datasourceUID).toBe('example-prom')
    expect(odd?.kind).toBe('unsupported')
    expect(note?.text).toBe('# Hello')
    expect(logs?.targets[0]?.datasourceUID).toBeUndefined()
    expect(logs?.targets[0]?.datasourceType).toBe('loki')
    expect(child?.rowTitle).toBe('Collapsed')
    expect(child?.targets[0]?.datasourceUID).toBeUndefined()
    expect(cpu?.rowTitle).toBeUndefined()
  })

  test('dashboard variables', () => {
    const { variables } = parseDashboard(body(dashboard))
    expect(variables.map((v) => v.name)).toEqual(['host', 'mode', 'job', 'window'])
    expect(variables[0]?.query).toBe('label_values(node_uname_info, host)')
    expect(variables[0]?.current).toEqual(['$__all'])
    expect(variables[0]?.includeAll).toBe(true)
    expect(variables[1]?.options).toEqual(['idle', 'system'])
    expect(variables[2]?.current).toEqual(['node'])
    expect(variables[3]?.options).toEqual(['1m', '5m'])
  })

  test('frontend settings', () => {
    expect(parseFrontendSettings(body(frontendSettings)).map((d) => d.uid)).toEqual(['example-prom', 'example-loki'])
  })

  test('query-only target is not taken for Prometheus', () => {
    const [panel] = parseDashboard(body({ dashboard: { panels: [{
      id: 1, type: 'stat', datasource: 'Other',
      fieldConfig: { defaults: { thresholds: { mode: 'absolute',
        steps: [{ color: 'red', value: 5 }, { color: 'green', value: null }] } } },
      targets: [{ refId: 'A', query: 'SELECT 1' }, { refId: 'B', expr: 'up' }],
    }] } })).panels
    expect(panel?.targets.map((t) => t.datasourceType)).toEqual(['unknown', undefined])
    expect(panel?.thresholdsArePercent).toBe(false)
    expect(panel?.thresholds.map((t) => t.value)).toEqual([undefined, 5])
  })
})

describe('malformed JSON', () => {
  const parsers = [
    parsePromResponse, parseLoki, (b: string) => parseAlertRules([b]), parseDashboard, parseSearch, parseLabelValues,
    parseDatasourceList, parseFrontendSettings,
  ]
  const inputs = [
    '', '{', 'null', '1', '"x"', '[]', '{}', '[null,1,"a",[]]', '{"data":null}',
    '{"status":"success","data":{"resultType":"vector","result":[null,{"value":[1]},{"value":["a","1"]},{"value":[1,""]}]}}',
    '{"data":{"resultType":"matrix","result":{"a":1}}}',
    '{"data":{"alerts":[null,{"labels":null,"state":7,"activeAt":3}]}}',
    '{"data":{"result":[{"stream":1,"values":[null,[1,2],["x","y"],["99999999999999999999","y"]]}]}}',
    '{"dashboard":{"panels":[null,{"type":"row","panels":7},{"targets":[null,{}]}],"templating":{"list":[{}]}}}',
    '{"datasources":{"a":null,"b":{"type":"loki"}}}',
  ]

  test('only ever a GrafanaError', () => {
    for (const parse of parsers) {
      for (const input of inputs) {
        try {
          parse(input)
        } catch (error) {
          expect(error).toBeInstanceOf(GrafanaError)
        }
      }
    }
  })

  test('a label called __proto__ or constructor is just a label', () => {
    const result = parsePromResponse(
      '{"data":{"resultType":"matrix","result":[{"metric":{"__proto__":"p"},"values":[[1,"1"]]}]}}', 'constructor')
    if (result.type !== 'matrix') throw new Error('expected a matrix')
    expect(result.series[0]?.name).toBe('{__proto__=p}')
  })
})
