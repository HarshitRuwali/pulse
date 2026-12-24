import { useRef, useState } from 'react'
import { View } from 'nitro-ui-renderer'
import { ChartView, type ChartLine } from 'app-pulsekit'
import { clock } from '../core/clock'
import { chartScale, linePoints, valueAt, type PlotRange } from '../core/plot'
import { format } from '../core/units'
import type { Series } from '../core/types'
import { rgba } from '../theme/themes'
import { Press } from './press'
import { Body, Figure } from './text'
import { useTheme } from './theme'

export interface PlotRule { value: number; color: string }

/** The same value while its parts are the same: a new list makes the phone draw the whole chart again. */
function useKept<T>(make: () => T, parts: readonly unknown[]): T {
  const last = useRef<{ parts: readonly unknown[]; value: T }>(undefined)
  const old = last.current
  if (old && old.parts.length === parts.length && parts.every((part, i) => Object.is(part, old.parts[i]))) return old.value
  const value = make()
  last.current = { parts, value }
  return value
}

/** Small, no axes: the shape of the last while. */
export function Sparkline({ series, colors, from, to, height = 58, max, label }: {
  series: Series[]; colors: string[]; from: number; to: number; height?: number; max?: number; label: string
}) {
  const { hairline } = useTheme()
  const lines = useKept((): ChartLine[] => {
    const range: PlotRange = { ...chartScale(series, max === undefined ? {} : { min: 0, max }), from, to }
    return series.map((s, i) => ({
      color: rgba(colors[i % colors.length] ?? '#808080'), points: linePoints(s.points, range), fill: i === 0 ? 0.16 : 0,
    }))
  }, [from, to, max, ...colors, ...series.map((s) => s.points)])
  const rules = useKept(() => [0, 0.5, 1].map((y) => ({ color: hairline, y, dashed: false })), [hairline])
  return (
    <ChartView label={label} lines={lines} layout={{ height }} rules={rules} />
  )
}

/** A full chart: scale on the right, times below, and a key that can hide lines. */
export function Plot({ series, unit, decimals, from, to, rules = [], min, max, label, height = 150 }: {
  series: Series[]; unit?: string; decimals?: number; from: number; to: number
  rules?: PlotRule[]; min?: number; max?: number; label: string; height?: number
}) {
  const { p, hairline, textScale } = useTheme()
  const axis = Math.round(58 * Math.max(1, textScale))
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set())
  /** The time under the finger. */
  const [cursor, setCursor] = useState<number>()
  const palette = [p.accentHi, p.label, p.extra, p.green, p.yellow, p.orange]
  const all = series.slice(0, 12).map((s, i) => ({ ...s, key: `${i}:${s.name}`, color: palette[i % palette.length] ?? p.accentHi }))
  const shown = all.filter((s) => !hidden.has(s.key))
  const scale = useKept(() => chartScale(shown, { ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }) }),
    [min, max, ...shown.map((s) => s.points)])
  const middle = (scale.min + scale.max) / 2
  const text = (value: number) => format(value, unit, decimals)
  const place = (value: number) => (value - scale.min) / (scale.max - scale.min)
  // A finger on the chart draws this again for every move. The lines stay as they are.
  const lines = useKept(() => shown.map((s, i): ChartLine => ({
    color: rgba(s.color), points: linePoints(s.points, { ...scale, from, to }), fill: i === 0 && shown.length < 3 ? 0.14 : 0,
  })), [scale, from, to, ...shown.flatMap((s) => [s.points, s.color])])
  const marks = useKept(() => [
    ...[0, 0.5, 1].map((y) => ({ color: hairline, y, dashed: false })),
    ...rules.filter((r) => r.value > scale.min && r.value < scale.max)
      .map((r) => ({ color: rgba(r.color, 0.8), y: place(r.value), dashed: true })),
  ], [hairline, scale, ...rules.flatMap((r) => [r.value, r.color])])
  const reading = (s: Series) => (cursor === undefined ? s.points.at(-1)?.value : valueAt(s.points, cursor)) ?? NaN
  const last = shown.map((s) => `${s.name} ${text(s.points.at(-1)?.value ?? NaN)}`).join(', ')
  return (
    <View layout={{ gap: 6 }}>
      <View layout={{ flexDirection: 'row', gap: 8 }}>
        <ChartView label={`${label}. ${last}`} layout={{ height, flex: 1 }} cursorColor={p.text}
          onScrub={(x) => { setCursor(x === undefined ? undefined : from + x * (to - from)) }}
          lines={lines} rules={marks} />
        <View layout={{ width: axis, height, justifyContent: 'space-between' }}>
          {[scale.max, middle, scale.min].map((value, i) => <Figure key={i} size={10} tone="faint" align="end">{text(value)}</Figure>)}
        </View>
      </View>
      <View layout={{ flexDirection: 'row', justifyContent: 'space-between', paddingRight: axis + 8 }}>
        <Figure size={10} tone="faint">{clock(from, to - from)}</Figure>
        {cursor !== undefined ? (
          <Figure size={11}>{shown.length === 1 && shown[0] ? `${clock(cursor, to - from)}  ${text(reading(shown[0]))}` : clock(cursor, to - from)}</Figure>
        ) : undefined}
        <Figure size={10} tone="faint">now</Figure>
      </View>
      {all.length > 1 ? (
        <View layout={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 12 }}>
          {all.map((s) => (
            <Press key={s.key} label={`${s.name}, ${text(s.points.at(-1)?.value ?? NaN)}`} hint="Shows or hides this line" isSelected={!hidden.has(s.key)}
              onPress={() => { setHidden(toggled(hidden, s.key)) }}
              layout={{ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, minWidth: 44, maxWidth: '100%' }}
              style={{}}>
              <View layout={{ width: 10, height: 3 }} style={{ background: hidden.has(s.key) ? p.faint : s.color, cornerRadius: 1.5 }} />
              <Body size={11.5} tone={hidden.has(s.key) ? 'faint' : 'dim'} lines={1} layout={{ flexShrink: 1 }}>{s.name}</Body>
              <Figure size={11} tone={hidden.has(s.key) ? 'faint' : 'text'}>{text(reading(s))}</Figure>
            </Press>
          ))}
        </View>
      ) : undefined}
      {series.length > all.length ? <Body size={11.5} tone="faint">{`${series.length - all.length} more lines are not drawn.`}</Body> : undefined}
    </View>
  )
}

function toggled(set: ReadonlySet<string>, key: string): ReadonlySet<string> {
  const next = new Set(set)
  if (!next.delete(key)) next.add(key)
  return next
}
