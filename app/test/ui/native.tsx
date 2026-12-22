// Stands in for the native half of NitroUI, so every screen can be mounted in
// a test. Imported first: it must run before any screen loads.

import { mock } from 'bun:test'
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

export const phone = {
  secrets: new Map<string, string>(),
  auth: 'ok' as 'ok' | 'cancelled' | 'failed' | 'unavailable',
  reasons: [] as string[],
  watching: undefined as string | undefined,
  seen: [] as string[],
  permission: 'on' as 'on' | 'off' | 'undecided',
  openedFromNotification: false,
  onOpened: undefined as (() => void) | undefined,
  locked: false,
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
    announce() {}
    hasTailnetAddress() { return false }
    lastAlertCheck = undefined
    set onOpenedFromNotification(open: (() => void) | undefined) { phone.onOpened = open }
    async notificationPermission() { return phone.permission }
    async requestNotifications() { return phone.permission }
    watchAlerts(address: string | undefined) { phone.watching = address }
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
