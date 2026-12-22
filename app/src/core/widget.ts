// What the home and lock screen widgets show: FleetSnapshot in ios/PulseWidgets.

import type { Theme } from '../theme/themes'
import type { HostSummary, Series } from './types'

const POINTS = 30

export function widgetData(hosts: readonly HostSummary[], alerts: number | undefined, average: Series | undefined, theme: Theme, at: number): string {
  const colors = ({ bg, text, dim, accentHi, green, orange, red }: Theme['light']) => ({ bg, text, dim, accent: accentHi, green, orange, red })
  const points = (average?.points ?? []).filter((p) => Number.isFinite(p.value))
  const every = Math.max(1, Math.ceil(points.length / POINTS))
  return JSON.stringify({
    at,
    up: hosts.filter((h) => h.isUp).length,
    down: hosts.filter((h) => !h.isUp).map((h) => h.name),
    // Left out when it is not known, and the widget then says so.
    ...(alerts === undefined ? {} : { alerts }),
    spark: points.filter((_, i) => i % every === 0).map((p) => Math.round(Math.min(Math.max(p.value / 100, 0), 1) * 1000) / 1000),
    light: colors(theme.light),
    dark: colors(theme.dark),
  })
}
