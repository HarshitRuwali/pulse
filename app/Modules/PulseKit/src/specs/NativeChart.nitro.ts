import { iOS } from 'nitro-core'
import type { View } from 'nitro-ui-renderer/hybrids'

export * from '#nitro/NativeChart'

/** Points are x, y pairs from 0 to 1, with y going up. A NaN pair breaks the line. */
export interface ChartLine {
  color: number
  points: number[]
  /** Opacity of the fill under the line, 0 for none. */
  fill: number
}
export interface ChartRule {
  color: number
  y: number
  dashed: boolean
}

@iOS({ language: 'swift', implementation: { className: 'HybridNativeChart' } })
export declare class NativeChart extends View {
  public constructor()
  lines: ChartLine[]
  rules: ChartRule[]
  lineWidth: number
  /** Holding and sliding a finger: x from 0 to 1, then undefined when it lifts. */
  onScrub: ((x: number | undefined) => void) | undefined
  cursorColor: number
  /** Read out by VoiceOver in place of the drawing. */
  label: string
}
