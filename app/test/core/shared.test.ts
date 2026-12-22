import { describe, expect, test } from 'bun:test'
import { groupAlerts, needsAttention } from '../../src/core/alerts'
import { naturalCompare } from '../../src/core/compare'
import { allowsPlainHTTP, isValidLabelName, normalizeURL, pickDatasource, urlHost } from '../../src/core/connection'
import { GrafanaError } from '../../src/core/errors'
import { grafanaColor } from '../../src/core/grafanaColor'
import { hostCharts, hostSelector } from '../../src/core/hostCharts'
import { merge, scope } from '../../src/core/knownHosts'
import { absoluteThresholds, thresholdColor } from '../../src/core/thresholds'
import { rangeSeconds, rangeStep, TIME_RANGES } from '../../src/core/timeRange'
import type { AlertState, DatasourceRef, HostSummary } from '../../src/core/types'
import { format } from '../../src/core/units'

const host = (name: string, isUp: boolean): HostSummary => ({ name, isUp, extraLabels: {}, isRemembered: false })

describe('datasource pick', () => {
  const found: DatasourceRef[] = [
    { uid: 'prom-a', name: 'A', type: 'prometheus' },
    { uid: 'prom-b', name: 'B', type: 'prometheus' },
    { uid: 'logs', name: 'Logs', type: 'loki' },
  ]
  test('saved choice is kept while listed', () => {
    expect(pickDatasource('prom-b', 'prometheus', found)).toBe('prom-b')
  })
  test('a recreated datasource falls back to the first', () => {
    expect(pickDatasource('prom-gone', 'prometheus', found)).toBe('prom-a')
  })
  test('no saved choice takes the first of the type', () => {
    expect(pickDatasource(undefined, 'loki', found)).toBe('logs')
    expect(pickDatasource('logs', 'prometheus', found)).toBe('prom-a')
  })
  test('none of the type gives undefined', () => {
    expect(pickDatasource('logs', 'loki', [])).toBeUndefined()
  })
})

describe('known hosts', () => {
  test('a missing remembered host is listed down', () => {
    const merged = merge([host('host-b', true)], ['host-a', 'host-b'])
    expect(merged.map((h) => [h.name, h.isUp, h.isRemembered]))
      .toEqual([['host-a', false, true], ['host-b', true, false]])
  })
  test('fetched hosts win over remembered ones', () => {
    const merged = merge([{ ...host('host-a', false), cpuPercent: 5 }], new Set(['host-a']))
    expect(merged.length).toBe(1)
    expect(merged[0]?.cpuPercent).toBe(5)
    expect(merged[0]?.isRemembered).toBe(false)
  })
  test('scope separates servers and labels', () => {
    const url = 'https://grafana.example.com'
    expect(new Set([
      scope({ baseURL: url, hostLabel: 'host' }),
      scope({ baseURL: url, hostLabel: 'instance' }),
      scope({ baseURL: 'https://grafana.example.org', hostLabel: 'host' }),
    ]).size).toBe(3)
  })
  test('names sort as people read them', () => {
    expect(['host-10', 'Host-2', 'host-1'].sort(naturalCompare)).toEqual(['host-1', 'Host-2', 'host-10'])
  })
})

describe('plain http', () => {
  test('local hosts may use it', () => {
    for (const name of ['192.0.2.10', '[2001:db8::1]', '2001:db8::1', '::ffff:192.0.2.1', 'grafana', 'grafana.local', 'Grafana.Local.']) {
      expect([name, allowsPlainHTTP(name)]).toEqual([name, true])
    }
  })
  test('qualified names need https', () => {
    for (const name of ['grafana.example.com', 'host-a.example.net', '', 'example.localhost']) {
      expect([name, allowsPlainHTTP(name)]).toEqual([name, false])
    }
  })
  test('normalizing an address', () => {
    expect(normalizeURL(' grafana.example.com/ ')).toBe('https://grafana.example.com')
    expect(normalizeURL('HTTP://user:pw@192.0.2.10:3000/g//?a=1#b')).toBe('http://192.0.2.10:3000/g')
    expect(normalizeURL('https://[2001:db8::1]:3000/a b')).toBe('https://[2001:db8::1]:3000/a%20b')
    expect(urlHost('http://[2001:db8::1]:3000')).toBe('[2001:db8::1]')
    for (const bad of ['', 'ftp://example.com', 'https://', 'not a url', 'https://example.com:99999']) {
      expect(() => normalizeURL(bad)).toThrow(GrafanaError)
    }
  })
  test('label names', () => {
    expect(isValidLabelName('host_1')).toBe(true)
    expect(isValidLabelName('1host')).toBe(false)
    expect(isValidLabelName('a-b')).toBe(false)
  })
})

describe('units', () => {
  test('formatting', () => {
    expect(format(42.14, 'percent')).toBe('42.1%')
    expect(format(0.5, 'percentunit')).toBe('50%')
    expect(format(1536, 'bytes')).toBe('1.5 KiB')
    expect(format(1500, 'decbytes')).toBe('1.5 kB')
    expect(format(2_000_000, 'Bps')).toBe('2 MB/s')
    expect(format(273_600, 's')).toBe('3d 4h')
    expect(format(720, 'dtdurations')).toBe('12m')
    expect(format(250, 'ms')).toBe('250ms')
    expect(format(1200, 'short')).toBe('1.2K')
    expect(format(150.4)).toBe('150')
    expect(format(3, 'none', 2)).toBe('3.00')
  })
  test('exact halves round to even, as printf does', () => {
    expect(format(0.125, 'none', 2)).toBe('0.12')
    expect(format(2.5, 'none', 0)).toBe('2')
    expect(format(-3.5, 'none', 0)).toBe('-4')
    expect(format(100.5)).toBe('100')
    expect(format(-0.04)).toBe('0')
    expect(format(NaN)).toBe('-')
  })
  test('time ranges', () => {
    expect(TIME_RANGES.map(rangeSeconds)).toEqual([3600, 21600, 86400, 604800])
    expect(TIME_RANGES.map(rangeStep)).toEqual([30, 120, 300, 1800])
  })
})

describe('colours and thresholds', () => {
  test('names, shades and hex', () => {
    expect(grafanaColor('green', 'light')).toBe('#34C759')
    expect(grafanaColor('green', 'dark')).toBe('#30D158')
    expect(grafanaColor('super-light-red', 'light')).toBe('#FF3B3080')
    expect(grafanaColor('dark-red', 'light')).toBe('#CC2F26')
    expect(grafanaColor('#abc', 'dark')).toBe('#AABBCC')
    expect(grafanaColor('#11223344', 'dark')).toBe('#11223344')
    expect(grafanaColor('constructor', 'light')).toBe('#3C3C4399')
    expect(grafanaColor('#zz', 'dark')).toBe('#EBEBF599')
  })

  const panel = (percent: boolean, min?: number, max?: number) => ({
    thresholds: [{ color: 'green' }, { value: 80, color: 'red' }],
    thresholdsArePercent: percent,
    ...(min === undefined ? {} : { min }),
    ...(max === undefined ? {} : { max }),
  })
  const values = (p: ReturnType<typeof panel>, low?: number, high?: number) =>
    absoluteThresholds(p, low, high).map((t) => t.value)

  test('absolute thresholds are unchanged', () => expect(values(panel(false, 0, 1000), 0, 10)).toEqual([undefined, 80]))
  test('percent thresholds use the panel range', () => expect(values(panel(true, 0, 1000), 0, 10)).toEqual([undefined, 800]))
  test('percent thresholds fall back to the data range', () => expect(values(panel(true), 10, 20)).toEqual([undefined, 18]))
  test('an empty range keeps the base step', () => {
    expect(values(panel(true), 42, 42)).toEqual([undefined])
    expect(values(panel(true))).toEqual([undefined])
    expect(values(panel(true, 5, 1), 0, 10)).toEqual([undefined])
  })
  test('colour of the highest step at or below the value', () => {
    const steps = panel(false).thresholds
    expect(thresholdColor(79, steps)).toBe('green')
    expect(thresholdColor(80, steps)).toBe('red')
    expect(thresholdColor(1, [])).toBe('text')
  })
})

describe('host charts', () => {
  test('queries, device filter and rate window', () => {
    const selector = hostSelector('host', 'host-a')
    const charts = hostCharts(selector, 30)
    expect(charts.map((c) => c.title)).toEqual(['CPU', 'Memory', 'Root disk', 'Network', 'Load'])
    expect(charts[0]?.queries[0]?.expr)
      .toBe('100 * (1 - avg(rate(node_cpu_seconds_total{mode="idle",host="host-a"}[300s])))')
    expect(charts[3]?.queries.map((q) => q.name)).toEqual(['rx', 'tx'])
    expect(charts[3]?.queries[0]?.expr).toStartWith('sum(rate(node_network_receive_bytes_total{device!~"lo|veth.*|')
    expect(charts[3]?.queries[0]?.expr).toEndWith('|dummy.*",host="host-a"}[300s]))')
    expect(charts[4]?.queries[2]?.expr).toBe('node_load15{host="host-a"}')
    expect(hostCharts(selector, 1800)[0]?.queries[0]?.expr).toContain('[1800s]')
  })
})

describe('alert groups', () => {
  test('firing, broken, pending and other', () => {
    const alert = (name: string, state: AlertState) => ({ id: name, name, state, labels: {}, annotations: {} })
    const groups = groupAlerts([
      alert('b10', 'firing'), alert('b2', 'firing'), alert('e', 'error'), alert('n', 'nodata'),
      alert('p', 'pending'), alert('q', 'normal'),
    ])
    expect(Object.values(groups).map((g) => g.map((a: { name: string }) => a.name)))
      .toEqual([['b2', 'b10'], ['e', 'n'], ['p'], ['q']])
    expect(['firing', 'error', 'nodata', 'pending', 'normal'].map((s) => needsAttention(s as AlertState)))
      .toEqual([true, true, true, false, false])
  })
})
