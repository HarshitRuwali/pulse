export type TimeRange = '1h' | '6h' | '24h' | '7d'

export const TIME_RANGES: readonly TimeRange[] = ['1h', '6h', '24h', '7d']

/** Length of the window. */
export function rangeSeconds(range: TimeRange): number {
  return { '1h': 3600, '6h': 21600, '24h': 86400, '7d': 604800 }[range]
}

/** Query resolution in seconds, chosen to give roughly 120 to 340 points. */
export function rangeStep(range: TimeRange): number {
  return { '1h': 30, '6h': 120, '24h': 300, '7d': 1800 }[range]
}
