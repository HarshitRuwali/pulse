import type { Panel, Threshold } from './types'

/**
 * Thresholds in data units. Percentage thresholds are placed between the
 * panel's min and max, or the data's own range where those are unset.
 */
export function absoluteThresholds(
  panel: Pick<Panel, 'thresholds' | 'thresholdsArePercent' | 'min' | 'max'>,
  dataMin?: number,
  dataMax?: number,
): Threshold[] {
  if (!panel.thresholdsArePercent) return panel.thresholds
  const low = panel.min ?? dataMin
  const high = panel.max ?? dataMax
  if (low === undefined || high === undefined || !(high > low)) {
    // No range to scale against (one value, or a flat line): keep only the
    // base colour, as Grafana does.
    return panel.thresholds.filter((step) => step.value === undefined)
  }
  return panel.thresholds.map((step) =>
    step.value === undefined
      ? { color: step.color }
      : { value: low + ((high - low) * step.value) / 100, color: step.color })
}

/** Colour name of the highest threshold at or below the value; 'text' when none is. */
export function thresholdColor(value: number, thresholds: readonly Threshold[]): string {
  let result = 'text'
  for (const step of thresholds) {
    if (step.value !== undefined && step.value > value) continue
    result = step.color
  }
  return result
}
