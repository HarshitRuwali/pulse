import { iOS } from 'nitro-core'
import type { View } from 'nitro-ui-renderer/hybrids'

export * from '#nitro/NativeTouchable'

export type TouchableRole = 'button' | 'header' | 'image' | 'none'

/** A container VoiceOver treats as one control. Touches are handled by gesture recognizers. */
@iOS({ language: 'swift', implementation: { className: 'HybridNativeTouchable' } })
export declare class NativeTouchable extends View {
  public constructor()
  label: string
  hint: string | undefined
  role: TouchableRole
  isSelected: boolean
  isEnabled: boolean
  /** VoiceOver's double tap. */
  onActivate: (() => void) | undefined
}
