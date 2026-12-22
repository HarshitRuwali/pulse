import { describe, expect, test } from 'bun:test'
import { average, fleetHeadline, fleetHistory, fleetOrder } from '../../src/core/fleet'
import { chartScale, linePoints, valueAt } from '../../src/core/plot'
import type { GrafanaAPI, HostSummary, Series } from '../../src/core/types'

const host = (name: string, isUp = true, isRemembered = false): HostSummary => ({ name, isUp, isRemembered, extraLabels: {} })
const line = (name: string, values: number[], step = 60_000): Series => ({ name, labels: { host: name }, points: values.map((value, i) => ({ date: i * step, value })) })

describe('headline', () => {
  test('a machine that is down comes first', () => {
    expect(fleetHeadline([host('a'), host('b', false)], 3)).toEqual({ mood: 'trouble', text: 'b is down.' })
    expect(fleetHeadline([host('b', false, true)], 0).text).toBe('b is silent.')
    expect(fleetHeadline([host('a', false), host('b', false)], 0).text).toBe('2 machines are down.')
  })
  test('quiet only when alerts were read', () => {
    expect(fleetHeadline([host('a')], 0)).toEqual({ mood: 'calm', text: 'all quiet.' })
    expect(fleetHeadline([host('a')], undefined).mood).toBe('busy')
    expect(fleetHeadline([host('a')], 1).text).toBe('one thing needs you.')
  })
  test('order: down first, then natural order', () => {
    expect(fleetOrder([host('n10'), host('n2'), host('z', false)]).map((h) => h.name)).toEqual(['z', 'n2', 'n10'])
  })
})

test('history groups by host and survives missing temperatures', async () => {
  const api = {
    promRange: async (q: string) => (q.includes('cpu') ? [line('a', [1, 3]), line('b', [3, 5])] : [line('a', [50])]),
    promInstant: async () => { throw new Error('no such metric') },
  } as unknown as GrafanaAPI
  const h = await fleetHistory(api, 'host', 3_600_000)
  expect(h.byHost['a']?.memory?.points[0]?.value).toBe(50)
  expect(h.byHost['b']?.memory).toBeUndefined()
  expect(h.total?.points.map((p) => p.value)).toEqual([2, 4])
  expect(average([])).toBeUndefined()
})

describe('plot', () => {
  test('scale is never empty and leaves room above', () => {
    expect(chartScale([])).toEqual({ min: 0, max: 1.08 })
    expect(chartScale([line('a', [0, 0])])).toEqual({ min: 0, max: 1 })
    expect(chartScale([line('a', [-5, -1])])).toEqual({ min: -5, max: 0 })
    expect(chartScale([line('a', [120])], { min: 0, max: 100 })).toEqual({ min: 0, max: 120 })
  })
  test('points run from 0 to 1, and a gap breaks the line', () => {
    const series = line('a', [0, 5, 10])
    expect(linePoints(series.points, { from: 0, to: 120_000, min: 0, max: 10 })).toEqual([0, 0, 0.5, 0.5, 1, 1])
    const gappy = [...series.points, { date: 600_000, value: 1 }]
    expect(linePoints(gappy, { from: 0, to: 600_000, min: 0, max: 10 }).filter((v) => Number.isNaN(v)).length).toBe(2)
  })
  test('the value under a finger is the nearest one, and none inside a gap', () => {
    const points = [...line('a', [0, 5, 10]).points, { date: 6_000_000, value: 1 }, { date: 6_060_000, value: 2 }]
    expect([0, 29_000, 31_000, 120_000].map((at) => valueAt(points, at))).toEqual([0, 0, 5, 10])
    expect(valueAt(points, 3_000_000)).toBeUndefined(); expect(valueAt(points, 9e9)).toBe(2); expect(valueAt([], 5)).toBeUndefined()
  })
})
