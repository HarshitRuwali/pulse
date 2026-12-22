import { iOS, type HybridObject } from 'nitro-core'

export * from '#nitro/PulseKit'

export type HapticKind = 'light' | 'selection' | 'success' | 'warning' | 'error'
/** `unavailable` means the phone has no passcode, so nobody can be checked. */
export type AuthResult = 'ok' | 'cancelled' | 'failed' | 'unavailable'

/** `undecided` means iOS has not asked yet. */
export type NotificationPermission = 'on' | 'off' | 'undecided'

/** Phone services the app needs and NitroUI does not provide. */
@iOS({ language: 'swift', implementation: { className: 'HybridPulseKit' } })
export declare class PulseKit extends HybridObject {
  public constructor()
  /** Undefined when there is none. Throws when the Keychain cannot be read, such as before the first unlock. */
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

  // Background alert checks. AlertWatch.swift in the app target does the work.
  notificationPermission(): Promise<NotificationPermission>
  /** Asks once; later calls answer with the choice already made. */
  requestNotifications(): Promise<NotificationPermission>
  /** Starts checking this server, or stops when the address is undefined. The token is read from the Keychain. */
  watchAlerts(address: string | undefined, hostLabel: string): void
  /** Alerts now on screen, by id with their names, so they are not announced again. */
  markAlertsSeen(ids: string[], names: string[]): void
  /** When the last background check finished, in epoch milliseconds. */
  readonly lastAlertCheck: number | undefined
  /** Called when a notification is tapped, for a running app. */
  onOpenedFromNotification: (() => void) | undefined
  /** True once after the user opened the app from a notification. */
  takeOpenedFromNotification(): boolean
}
