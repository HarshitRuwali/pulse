// Turns values into chart coordinates.

import type { Series, TimePoint } from './types'

export interface Scale { min: number; max: number }
export interface PlotRange extends Scale { from: number; to: number }

/** Covers the data, starts at zero when all of it is positive, and is never empty. */
export function chartScale(series: readonly Series[], fixed: Partial<Scale> = {}): Scale {
  let low = Infinity
  let high = -Infinity
  for (const { points } of series) {
    for (const { value } of points) {
      if (!Number.isFinite(value)) continue
      low = Math.min(low, value)
      high = Math.max(high, value)
    }
  }
  if (low > high) { low = 0; high = 1 }
  const min = fixed.min ?? Math.min(low, 0)
  // Room above the line, unless the data is negative.
  let max = fixed.max === undefined ? (high > 0 ? high * 1.08 : 0) : Math.max(fixed.max, high)
  if (!(max > min)) max = min + 1
  return { min, max }
}

/** x, y pairs from 0 to 1. A gap of more than three steps breaks the line. */
export function linePoints(points: readonly TimePoint[], range: PlotRange): number[] {
  const width = range.to - range.from
  const height = range.max - range.min
  const result: number[] = []
  let step = Infinity
  for (let i = 1; i < points.length; i++) step = Math.min(step, (points[i]?.date ?? 0) - (points[i - 1]?.date ?? 0))
  let previous: number | undefined
  for (const { date, value } of points) {
    if (date < range.from || date > range.to) continue
    if (previous !== undefined && date - previous > step * 3) result.push(NaN, NaN)
    result.push((date - range.from) / width, Number.isFinite(value) ? (value - range.min) / height : NaN)
    previous = date
  }
  return result
}

/** The value closest in time, or undefined inside a gap. */
export function valueAt(points: readonly TimePoint[], at: number): number | undefined {
  let low = 0
  let high = points.length - 1
  while (low < high) {
    const middle = (low + high) >> 1
    if ((points[middle]?.date ?? 0) < at) low = middle + 1
    else high = middle
  }
  const [before, after] = [points[low - 1], points[low]]
  const nearest = before && after ? (at - before.date < after.date - at ? before : after) : after ?? before
  if (!nearest) return undefined
  const step = before && after ? after.date - before.date : Infinity
  const usual = points.length > 1 ? ((points.at(-1)?.date ?? 0) - (points[0]?.date ?? 0)) / (points.length - 1) : Infinity
  if (Number.isFinite(step) && step > usual * 3 && Math.abs(nearest.date - at) > usual) return undefined
  return Number.isFinite(nearest.value) ? nearest.value : undefined
}
