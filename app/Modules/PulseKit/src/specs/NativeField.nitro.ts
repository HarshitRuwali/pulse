import { iOS } from 'nitro-core'
import type { View } from 'nitro-ui-renderer/hybrids'

export * from '#nitro/NativeField'

export type FieldKeyboard = 'text' | 'url'
export type FieldReturnKey = 'next' | 'go' | 'done' | 'search'

/**
 * A one-line field for addresses, names and tokens: no autocorrection, no smart
 * punctuation. A `secret` field shows dots, also while it is being edited, unless it is
 * `revealed`. It does not use the system password entry, because iOS then offers to save
 * the token to Passwords, which can sync it to other devices.
 */
@iOS({ language: 'swift', implementation: { className: 'HybridNativeField' } })
export declare class NativeField extends View {
  public constructor()
  label: string
  placeholder: string
  secret: boolean
  /** Shows the text of a secret field. Leaving the app hides it again. */
  revealed: boolean
  keyboard: FieldKeyboard
  returnKey: FieldReturnKey
  fontSize: number
  textColor: number
  placeholderColor: number
  onChange: ((text: string) => void) | undefined
  onSubmit: (() => void) | undefined
  /** Sets the text without calling onChange. */
  setText(text: string): void
  focus(): void
  blur(): void
}
