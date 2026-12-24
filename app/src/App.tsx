import { useEffect, useState } from 'react'
import { isLiquidGlassSupported, LiquidGlassView } from 'nitro-ui-glass'
import { createStackNavigator, NavigationContainer } from 'nitro-ui-navigation'
import { useSafeAreaInsets, View } from 'nitro-ui-renderer'
import { needsAttention } from './core/alerts'
import { alertKey } from './core/parsing'
import { AlertPage, Alerts } from './screens/Alerts'
import { Board, Boards } from './screens/Boards'
import { ActionPage, LinkPage, UnlockPage } from './screens/Controls'
import { Fleet } from './screens/Fleet'
import { HistoryPage } from './screens/History'
import { Host } from './screens/Host'
import { Logs, LogsPage } from './screens/Logs'
import { ResourcePage, ResourcesPage } from './screens/Resources'
import { useNav, type Routes } from './screens/routes'
import { ExtensionPage, Settings, Setup } from './screens/Settings'
import { kit, store } from './state/device'
import { expireAnswers, useAppState, useForeground } from './state/hooks'
import { useAlerts } from './state/queries'
import { isDemo } from './demo'
import { rgba } from './theme/themes'
import { Icon, Loading, Page } from './ui/parts'
import { Press } from './ui/press'
import { Display, Figure } from './ui/text'
import { ThemeProvider, useTheme } from './ui/theme'

const Stack = createStackNavigator<Routes>()

const TABS = [
  { id: 'fleet', icon: 'server.rack' },
  { id: 'alerts', icon: 'bell' },
  { id: 'boards', icon: 'chart.xyaxis.line' },
  { id: 'logs', icon: 'text.alignleft' },
] as const
type Tab = (typeof TABS)[number]['id']

function Home() {
  const { p } = useTheme()
  const connection = useAppState((s) => s.connectionID)
  const isConnected = useAppState((s) => s.settings !== undefined)
  const [tab, setTab] = useState<Tab>('fleet')
  useEffect(() => { if (!isConnected) setTab('fleet') }, [isConnected])
  const isForeground = useForeground()
  const isLocked = useAppState((s) => s.isLocked)
  useEffect(() => { if (isForeground && isLocked) store.reload() }, [isForeground, isLocked])
  const nav = useNav()
  useEffect(() => {
    const open = () => {
      if (!kit.takeOpenedFromNotification()) return
      expireAnswers()
      setTab('alerts')
      nav.popToTop()
    }
    // Once for a tap that started the app, then as they come.
    if (isForeground) open()
    kit.onOpenedFromNotification = open
    return () => { kit.onOpenedFromNotification = undefined }
  }, [isForeground, nav])
  if (isLocked) return <Page title="pulse"><Loading what="this phone's keychain" /></Page>
  if (!isConnected) return <Setup />
  const Screen = { fleet: Fleet, alerts: Alerts, boards: Boards, logs: Logs }[tab]
  return (
    <View layout={{ flex: 1 }} style={{ background: p.bg }}>
      {/* A new key per server and tab: nothing typed or loaded carries over. */}
      <Screen key={`${connection}:${tab}`} />
      <Dock tab={tab} onChange={setTab} />
    </View>
  )
}

function Dock({ tab, onChange }: { tab: Tab; onChange: (tab: Tab) => void }) {
  const nav = useNav()
  const { p, hairline, scheme } = useTheme()
  const insets = useSafeAreaInsets()
  const alerts = useAlerts()
  const urgent = alerts.data?.filter((a) => needsAttention(a.state))
  const attention = urgent?.length ?? 0
  useEffect(() => {
    // An old answer would make the background check announce the difference.
    if (urgent && !alerts.isSaved) kit.markAlertsSeen(urgent.map((a) => alertKey(a.name, a.labels)), urgent.map((a) => a.name))
  }, [alerts.data])
  const glass = {
    // Before iOS 26 there is no glass, so the surface is nearly opaque instead.
    ...(isLiquidGlassSupported ? { tintColor: rgba(p.surface, 0.45) } : {}),
    colorScheme: scheme,
  }
  const back = isLiquidGlassSupported ? {} : { background: rgba(p.surface, 0.96), borderColor: hairline }
  return (
    <View layout={{ position: 'absolute', left: 18, right: 18, bottom: Math.max(insets.bottom - 8, 12), flexDirection: 'row', gap: 10 }}>
      <LiquidGlassView {...glass} layout={{ flex: 1, height: 60, flexDirection: 'row', padding: 5, gap: 3, borderWidth: isLiquidGlassSupported ? 0 : 1 }} style={{ cornerRadius: 30, ...back }}>
        {TABS.map(({ id, icon }) => {
          const isSelected = id === tab
          const count = id === 'alerts' ? attention : 0
          return (
            <Press key={id} label={count > 0 ? `${id}, ${count} need attention` : id} isSelected={isSelected} onPress={() => { onChange(id) }}
              layout={{ flex: 1, height: 50, alignItems: 'center', justifyContent: 'center', gap: 4 }}
              style={{ cornerRadius: 25, ...(isSelected ? { background: p.accent } : {}) }}>
              <Icon name={icon} size={17} color={isSelected ? p.onAccent : p.dim} />
              <Display isFixed size={10} color={isSelected ? p.onAccent : p.dim}>{id}</Display>
              {count > 0 ? (
                <View layout={{ position: 'absolute', top: 3, right: 12, minWidth: 17, height: 17, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center' }}
                  style={{ background: p.red, cornerRadius: 8.5 }}>
                  <Figure size={10} color={p.bg}>{count > 99 ? '99+' : String(count)}</Figure>
                </View>
              ) : undefined}
            </Press>
          )
        })}
      </LiquidGlassView>
      <LiquidGlassView {...glass} layout={{ width: 60, height: 60, borderWidth: isLiquidGlassSupported ? 0 : 1 }} style={{ cornerRadius: 30, ...back }}>
        <Press label="settings" onPress={() => { nav.push('Settings') }} layout={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="gearshape" size={20} color={p.dim} />
        </Press>
      </LiquidGlassView>
    </View>
  )
}

/** Keeps the background check pointed at the current server, and off after sign out. */
function useAlertWatch() {
  const address = useAppState((s) => (isDemo(s.settings?.baseURL) ? undefined : s.settings?.baseURL))
  const notifies = useAppState((s) => s.notifies)
  const prometheus = useAppState((s) => s.settings?.prometheusUID)
  const label = useAppState((s) => s.settings?.hostLabel) ?? 'host'
  const isLocked = useAppState((s) => s.isLocked)
  // While locked there seems to be no server; acting on that would wipe what was known.
  useEffect(() => { if (!isLocked) kit.watchAlerts(address, label, prometheus, notifies) }, [address, label, prometheus, notifies, isLocked])
  const isConnected = useAppState((s) => s.settings !== undefined)
  useEffect(() => { if (!isLocked && !isConnected) kit.setWidgetData(undefined) }, [isLocked, isConnected])
}

export function App() {
  useAlertWatch()
  // Signing out or switching server closes every open page of the old one.
  const isConnected = useAppState((s) => s.settings !== undefined)
  const server = useAppState((s) => s.settings?.baseURL)
  return (
    <ThemeProvider>
      <NavigationContainer key={isConnected ? server : 'setup'}>
        <Stack.Navigator initialRouteName="Home" screenOptions={{ headerShown: false }}>
          <Stack.Screen name="Home" component={Home} />
          <Stack.Screen name="Host" component={Host} />
          <Stack.Screen name="Alert" component={AlertPage} />
          <Stack.Screen name="Board" component={Board} />
          <Stack.Screen name="Logs" component={LogsPage} />
          <Stack.Screen name="Settings" component={Settings} />
          <Stack.Screen name="Extension" component={ExtensionPage} />
          <Stack.Screen name="History" component={HistoryPage} />
          <Stack.Screen name="Resources" component={ResourcesPage} />
          <Stack.Screen name="Resource" component={ResourcePage} />
          <Stack.Screen name="Unlock" component={UnlockPage} />
          <Stack.Screen name="Link" component={LinkPage} />
          <Stack.Screen name="Action" component={ActionPage} />
        </Stack.Navigator>
      </NavigationContainer>
    </ThemeProvider>
  )
}
