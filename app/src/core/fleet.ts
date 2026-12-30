// The Fleet screen's queries and wording.

import { sortByName } from './compare'
import { memoryPercent } from './memory'
import type { GrafanaAPI, HostSummary, Series } from './types'

export interface HostHistory { cpu?: Series; memory?: Series; celsius?: number }
export interface FleetHistory { from: number; to: number; byHost: Record<string, HostHistory>; total?: Series }

const WINDOW_MS = 3_600_000
const STEP_SECONDS = 60

/** One hour of CPU and memory for every host in two queries, not two per host. */
export async function fleetHistory(api: GrafanaAPI, label: string, now: number, signal?: AbortSignal): Promise<FleetHistory> {
  const from = now - WINDOW_MS
  const range = (query: string) => api.promRange(query, from, now, STEP_SECONDS, signal)
  const [cpu, memory, heat] = await Promise.all([
    range(`100 * (1 - avg by (${label}) (rate(node_cpu_seconds_total{mode="idle"}[5m])))`),
    range(memoryPercent({ by: label })),
    // Many machines report no temperature, so its absence is not an error.
    api.promInstant(`max by (${label}) (node_hwmon_temp_celsius)`, undefined, signal).catch(() => []),
  ])
  const byHost: Record<string, HostHistory> = {}
  const at = (name: string | undefined): HostHistory | undefined =>
    name === undefined || name === '' ? undefined : (byHost[name] ??= {})
  for (const series of cpu) { const host = at(series.labels[label]); if (host) host.cpu = series }
  for (const series of memory) { const host = at(series.labels[label]); if (host) host.memory = series }
  for (const sample of heat) {
    const host = at(sample.labels[label])
    if (host && sample.value > 0 && sample.value < 150) host.celsius = sample.value
  }
  const total = average(cpu)
  return { from, to: now, byHost, ...(total ? { total } : {}) }
}

/** The mean of all lines at each time. */
export function average(series: readonly Series[]): Series | undefined {
  const sums = new Map<number, { sum: number; count: number }>()
  for (const { points } of series) {
    for (const { date, value } of points) {
      if (!Number.isFinite(value)) continue
      const slot = sums.get(date) ?? { sum: 0, count: 0 }
      sums.set(date, { sum: slot.sum + value, count: slot.count + 1 })
    }
  }
  if (sums.size === 0) return undefined
  const points = [...sums].sort((a, b) => a[0] - b[0]).map(([date, { sum, count }]) => ({ date, value: sum / count }))
  return { name: 'fleet', labels: {}, points }
}

export type Mood = 'calm' | 'busy' | 'trouble'

/** The one sentence at the top: is anything wrong? */
export function fleetHeadline(hosts: readonly HostSummary[], alerts: number | undefined): { mood: Mood; text: string } {
  const down = hosts.filter((h) => !h.isUp)
  const first = down[0]
  if (first && down.length === 1) return { mood: 'trouble', text: `${first.name} is ${first.isRemembered ? 'silent' : 'down'}.` }
  if (down.length > 1) return { mood: 'trouble', text: `${down.length} machines are down.` }
  if (alerts === undefined) return { mood: 'busy', text: 'machines up. alerts unknown.' }
  if (alerts > 0) return { mood: 'busy', text: alerts === 1 ? 'one thing needs you.' : `${alerts} things need you.` }
  return { mood: 'calm', text: 'all quiet.' }
}

/** Down first, then favourites, then the rest, each by name. */
export function fleetOrder(hosts: readonly HostSummary[], favourites: readonly string[] = []): HostSummary[] {
  const rank = (h: HostSummary) => (!h.isUp ? 0 : favourites.includes(h.name) ? 1 : 2)
  const sorted = sortByName([...hosts])
  return [0, 1, 2].flatMap((wanted) => sorted.filter((h) => rank(h) === wanted))
}
