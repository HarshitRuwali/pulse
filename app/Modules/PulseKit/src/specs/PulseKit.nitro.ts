import { iOS, type HybridObject } from 'nitro-core'

export * from '#nitro/PulseKit'

export type HapticKind = 'light' | 'selection' | 'success' | 'warning' | 'error'
/** `unavailable` means the phone has no passcode, so nobody can be checked. */
export type AuthResult = 'ok' | 'cancelled' | 'failed' | 'unavailable'

/** Phone services the app needs and NitroUI does not provide. */
@iOS({ language: 'swift', implementation: { className: 'HybridPulseKit' } })
export declare class PulseKit extends HybridObject {
  public constructor()
  /** Reads a secret from the Keychain. */
  getSecret(key: string): string | undefined
  /** Stores a secret on this device only, readable after the first unlock. Throws when it cannot. */
  setSecret(key: string, value: string): void
  deleteSecret(key: string): void
  /** Face ID, Touch ID or the passcode. Never remembers an earlier success. */
  authenticate(reason: string): Promise<AuthResult>
  haptic(kind: HapticKind): void
  /** True when a tunnel interface holds a Tailscale address. Only used to explain a failure. */
  hasTailnetAddress(): boolean
  /** Speaks a message to VoiceOver users. */
  announce(message: string): void
  readonly reduceMotion: boolean
}
