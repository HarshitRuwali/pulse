// Stands in for the native half of NitroUI, so every screen can be mounted in
// a test. Imported first: it must run before any screen loads.

import { mock } from 'bun:test'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import type { ReactNode } from 'react'

const here = createRequire(import.meta.url)
const navigationRequire = createRequire(join(dirname(here.resolve('nitro-ui-navigation/package.json')), 'src/index.ts'))
const core = navigationRequire('@react-navigation/core')
const routers = navigationRequire('@react-navigation/routers')

class Recognizer { minimumPressDuration = 0.5 }
const subscription = { remove: () => {} }
const animator = { startAnimation: () => {} }
/** What a ref to a native view gives. */
export const nativeView = {
  getFrame: () => ({ x: 0, y: 0, width: 300, height: 56 }),
  setScale: () => {}, setTranslation: () => {}, setHidden: () => {},
  animate: (_s: number, _c: number, change: () => void) => { change(); return animator },
}

mock.module('nitro-ui-renderer', () => ({
  View: 'View', Text: 'Text', Image: 'Image', ScrollView: 'ScrollView', ScrollViewContent: 'ScrollViewContent',
  TapGestureRecognizer: class extends Recognizer { onTap?: () => void },
  LongPressGestureRecognizer: class extends Recognizer { onLongPress?: (r: { state: number }, view: unknown) => void },
  GestureRecognizerState: { Began: 1, Ended: 3, Cancelled: 4 },
  AnimationCurve: { Linear: 0, EaseIn: 1, EaseOut: 2, EaseInOut: 3 },
  useSafeAreaInsets: () => ({ top: 59, bottom: 34, left: 0, right: 0 }),
  useKeyboardInset: () => 0,
  useColorScheme: () => 'dark',
  Appearance: { setColorScheme: () => {} },
  Application: { state: 'active', addOnStateChangedListener: () => subscription },
  registerApp: () => {},
}))
mock.module('nitro-ui-glass', () => ({ isLiquidGlassSupported: false, LiquidGlassView: 'LiquidGlassView' }))
mock.module('nitro-links', () => ({ Linking: { openURL: async () => {} } }))

function StackNavigator(props: Record<string, unknown>) {
  const { state, descriptors, render } = core.useNavigationBuilder(routers.StackRouter, props)
  return render(<>{state.routes.map((r: { key: string }): ReactNode => <screen-host key={r.key}>{descriptors[r.key].render()}</screen-host>)}</>)
}
mock.module('nitro-ui-navigation', () => ({
  NavigationContainer: core.BaseNavigationContainer, useNavigation: core.useNavigation,
  createStackNavigator: core.createNavigatorFactory(StackNavigator),
}))

/** How many requests the app is waiting for. Tests wait for these, not for a fixed time. */
export const network = { open: 0 }
const send = globalThis.fetch
globalThis.fetch = (async (...request: Parameters<typeof fetch>) => {
  network.open++
  try {
    const answer = await send(...request)
    // Read here, so that a request counts as open until its whole answer has arrived.
    return new Response(await answer.text() || null, { status: answer.status, headers: answer.headers })
  } finally { network.open-- }
}) as typeof fetch

// The app asks a server every 1.5 s how an action is going. The fake ones finish much sooner.
const { follow } = await import('../../src/state/follow')
mock.module('../../src/state/follow', () => ({ follow: ((task, options) => follow(task, options ?? { intervalMs: 50 })) as typeof follow }))

export const phone = {
  secrets: new Map<string, string>(),
  auth: 'ok' as 'ok' | 'cancelled' | 'failed' | 'unavailable',
  reasons: [] as string[],
  /** The server it notifies about, and the one it checks for the widgets. */
  watching: undefined as string | undefined,
  background: undefined as string | undefined,
  seen: [] as string[],
  widget: undefined as string | undefined,
  permission: 'on' as 'on' | 'off' | 'undecided',
  openedFromNotification: false,
  onOpened: undefined as (() => void) | undefined,
  locked: false,
  copied: undefined as string | undefined,
  /** When set, Face ID stays on screen until this resolves. */
  ask: undefined as Promise<'ok'> | undefined,
}
mock.module('app-pulsekit', () => ({
  Touchable: 'Touchable', NativeTextField: 'NativeTextField', ChartView: 'ChartView',
  PulseKit: class {
    reduceMotion = false
    getSecret(key: string) { if (phone.locked) throw new Error('locked'); return phone.secrets.get(key) }
    setSecret(key: string, value: string) { phone.secrets.set(key, value) }
    deleteSecret(key: string) { phone.secrets.delete(key) }
    async authenticate(reason: string) { phone.reasons.push(reason); return phone.ask ?? phone.auth }
    haptic() {}
    copy(text: string) { phone.copied = text }
    announce() {}
    textScale = 1
    set onTextScaleChanged(_: unknown) {}
    sha256(text: string) { return createHash('sha256').update(text).digest('hex') }
    hmacSha256(key: string, text: string) { return createHmac('sha256', Buffer.from(key, 'hex')).update(text).digest('hex') }
    randomHex(bytes: number) { return randomBytes(bytes).toString('hex') }
    hasTailnetAddress() { return false }
    lastAlertCheck = undefined
    set onOpenedFromNotification(open: (() => void) | undefined) { phone.onOpened = open }
    async notificationPermission() { return phone.permission }
    async requestNotifications() { return phone.permission }
    watchAlerts(address: string | undefined, _label: string, _uid: string | undefined, notifies: boolean) { phone.background = address; phone.watching = notifies ? address : undefined }
    setWidgetData(json: string | undefined) { phone.widget = json }
    markAlertsSeen(_ids: string[], names: string[]) { phone.seen = names }
    takeOpenedFromNotification() { const was = phone.openedFromNotification; phone.openedFromNotification = false; return was }
  },
}))
mock.module('nitro-mmkv', () => ({
  MMKV: class {
    private readonly map = new Map<string, string>()
    getString(key: string) { return this.map.get(key) }
    set(key: string, value: string) { this.map.set(key, value) }
    remove(key: string) { this.map.delete(key) }
  },
}))
declare module 'react' {
  namespace JSX { interface IntrinsicElements { 'screen-host': { children?: ReactNode; key?: string } } }
}
