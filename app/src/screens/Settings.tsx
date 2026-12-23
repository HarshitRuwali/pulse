import { useEffect, useRef, useState } from 'react'
import { View } from 'nitro-ui-renderer'
import { isAbort } from '../core/http'
import { isDemo } from '../demo'
import { extensionById, extensions } from '../extensions/registry'
import { kit, store } from '../state/device'
import { useAppState, useForeground, useLoad } from '../state/hooks'
import type { NotificationPermission } from 'app-pulsekit'
import { format } from '../core/units'
import { THEMES, type ThemeId } from '../theme/themes'
import { Button, Press, TextButton } from '../ui/press'
import { Card, Divider, Field, Icon, Loading, Notice, Page, Row, Section, Segmented } from '../ui/parts'
import { Body, Display } from '../ui/text'
import { useTheme } from '../ui/theme'
import { explain } from './errors'
import { useResources } from './Controls'
import { useNav } from './routes'

/** First launch, and "Change connection" in Settings. */
export function ConnectForm({ onDone }: { onDone?: () => void }) {
  const settings = useAppState((s) => s.settings)
  const values = useRef({ address: settings?.baseURL ?? '', token: '', label: settings?.hostLabel ?? 'host' })
  const [isBusy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ text: string; isError: boolean }>()
  const connect = async () => {
    setBusy(true)
    setMessage(undefined)
    try {
      const { address, token, label } = values.current
      const version = await store.connect(address, token, label)
      setMessage({ text: `Connected to Grafana ${version}`, isError: false })
      onDone?.()
    } catch (error) {
      if (!isAbort(error)) setMessage({ text: error instanceof Error ? explain(error) : String(error), isError: true })
    } finally {
      setBusy(false)
    }
  }
  return (
    <View layout={{ gap: 14 }}>
      <Field title="Grafana address" label="Grafana address" placeholder="grafana.example.com" keyboard="url" returnKey="next"
        defaultValue={values.current.address} onChange={(t) => { values.current.address = t }} />
      <Field title="Service account token" label="Service account token" secret returnKey="go" onSubmit={() => { void connect() }}
        placeholder={settings ? 'Saved. Leave blank to keep it' : 'glsa_...'} onChange={(t) => { values.current.token = t }}
        help="Kept in this phone’s Keychain. The Viewer role is enough." />
      <Field title="Host label" label="Host label" placeholder="host" defaultValue={values.current.label} onChange={(t) => { values.current.label = t }}
        help="The Prometheus label that names your machines, often host or instance." />
      <Button title="Connect" isPrimary isBusy={isBusy} onPress={() => { void connect() }} />
      {message ? (message.isError ? <Notice tone="red" message={message.text} /> : <Body tone="green" align="center">{message.text}</Body>) : undefined}
    </View>
  )
}

export function Setup() {
  const { p } = useTheme()
  return (
    <Page title="pulse">
      <View layout={{ gap: 8, marginTop: 8 }}>
        <Display size={28} lines={3}>your machines, in your pocket.</Display>
        <Body tone="dim" color={p.dim}>Connect Grafana to see them.</Body>
      </View>
      <ConnectForm />
      <TryDemo />
      <Section title="where to get a token">
        <Card gap={6}>
          <Body size={13.5} tone="dim">1. In Grafana, open Administration, Users and access, Service accounts.</Body>
          <Body size={13.5} tone="dim">2. Add a service account with the Viewer role.</Body>
          <Body size={13.5} tone="dim">3. Add a token to it and paste it above.</Body>
        </Card>
      </Section>
      <Section title="look"><ThemePicker /></Section>
    </Page>
  )
}

/** Shows the whole app without a server. */
function TryDemo() {
  const [isBusy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()
  const start = async () => {
    setBusy(true)
    try { await store.startDemo() } catch (error) {
      if (!isAbort(error)) setProblem(error instanceof Error ? error.message : String(error))
      setBusy(false)
    }
  }
  return (
    <View layout={{ gap: 10 }}>
      <Button title="Look around with example data" isBusy={isBusy} onPress={() => { void start() }} />
      {problem ? <Notice tone="red" message={problem} /> : undefined}
    </View>
  )
}

export function Settings() {
  const nav = useNav()
  const settings = useAppState((s) => s.settings)
  const seconds = useAppState((s) => s.refreshSeconds)
  const enabled = useAppState((s) => s.extensions)
  const [isEditing, setEditing] = useState(false)
  const about = useLoad('about', async (api, signal) => {
    const [version, sources] = await Promise.all([api.checkConnection(signal), api.discoverDatasources(signal)])
    return { version, sources }
  })
  const missing = about.data
    ? ([['Prometheus', settings?.prometheusUID], ['Loki', settings?.lokiUID]] as const)
      .filter(([, uid]) => uid !== undefined && !about.data?.sources.some((s) => s.uid === uid)).map(([kind]) => kind)
    : []
  return (
    <Page title="settings" onBack={() => { nav.goBack() }}>
      {isDemo(settings?.baseURL) ? <Notice message="This is example data. Sign out below to connect your own Grafana." /> : undefined}
      <Section title="look"><ThemePicker /></Section>
      <Section title="grafana" {...(about.data ? { detail: about.data.version } : {})}>
        {about.error ? <Notice message={explain(about.error)} onRetry={about.reload} /> : undefined}
        <Card padding={0}>
          <Row title={settings?.baseURL.replace(/^https?:\/\//, '') ?? 'Not connected'} subtitle={`Machines named by “${settings?.hostLabel ?? 'host'}”`} />
          <Divider />
          <Row title={isEditing ? 'Close' : 'Change connection'} onPress={() => { setEditing(!isEditing) }} showsChevron={!isEditing} />
        </Card>
      </Section>
      {isEditing ? <ConnectForm onDone={() => { setEditing(false) }} /> : undefined}
      {about.data ? (
        <Section title="datasources">
          <Card padding={0}>
            {about.data.sources.map((source, i) => (
              <View key={source.uid}>
                {i > 0 ? <Divider /> : undefined}
                <Row title={source.name} subtitle={source.type} showsChevron={false}
                  isSelected={source.uid === settings?.prometheusUID || source.uid === settings?.lokiUID}
                  onPress={() => { store.chooseDatasource(source) }} />
              </View>
            ))}
          </Card>
          {missing.map((kind) => <Notice key={kind} tone="red" message={`The ${kind} datasource in use is no longer in Grafana. Choose another.`} />)}
        </Section>
      ) : about.error ? undefined : <Loading what="datasources" />}
      <Section title="extensions">
        <Card padding={0}>
          {extensions.map((e, i) => (
            <View key={e.id}>
              {i > 0 ? <Divider /> : undefined}
              <Row title={e.name} subtitle={e.summary} value={enabled[e.id] ? 'on' : 'off'} onPress={() => { nav.push('Extension', { id: e.id }) }} />
            </View>
          ))}
        </Card>
      </Section>
      <Section title="actions"><Card padding={0}><Row title="History" subtitle="What you did from this phone" onPress={() => { nav.push('History') }} /></Card></Section>
      {isDemo(settings?.baseURL) ? undefined : <Notifications />}
      <Section title="refresh">
        <Segmented isWide value={String(seconds)} onChange={(id) => { store.setRefreshSeconds(Number(id)) }}
          options={[...new Set([10, 30, 60, 300, seconds])].sort((a, b) => a - b).map((s) => ({ id: String(s), title: s < 60 ? `${s} s` : `${Math.round(s / 60)} min` }))} />
      </Section>
      <SignOut />
      <Body size={12} tone="faint" align="center">Pulse is independent of Grafana Labs and Proxmox. Fonts: Departure Mono and Geist Mono, under the SIL Open Font License.</Body>
    </Page>
  )
}

function Notifications() {
  const notifies = useAppState((s) => s.notifies)
  const isForeground = useForeground()
  const [permission, setPermission] = useState<NotificationPermission>()
  // Read again on return: the user may have just changed it in iOS Settings.
  useEffect(() => {
    if (!isForeground) return
    let isCurrent = true
    void kit.notificationPermission().then((p) => { if (isCurrent) setPermission(p) })
    return () => { isCurrent = false }
  }, [isForeground])
  const toggle = async () => {
    if (notifies) { store.setNotifies(false); return }
    const answer = await kit.requestNotifications()
    setPermission(answer)
    if (answer === 'on') store.setNotifies(true)
  }
  const last = kit.lastAlertCheck
  return (
    <Section title="notifications">
      <Card padding={0}>
        <Row title="Alert notifications" subtitle="New and resolved alerts, while the app is closed" value={notifies ? 'on' : 'off'} showsChevron={false} onPress={() => { void toggle() }} />
      </Card>
      {permission === 'off' ? <Notice message="iOS is blocking them. Allow notifications for Pulse in iOS Settings." /> : undefined}
      {notifies && permission !== 'off' ? (
        <Body size={12} tone="faint" layout={{ marginLeft: 4 }}>
          {`iOS decides when the check runs, often every 15 to 60 minutes and only when the phone can reach Grafana. Do not rely on it for emergencies. ${last === undefined ? 'It has not run yet.' : `Last check ${format(Math.max(0, Date.now() - last) / 1000, 'dtdurations', 0)} ago.`}`}
        </Body>
      ) : undefined}
    </Section>
  )
}

/** Turns into "are you sure" for four seconds. */
function SignOut() {
  const [isAsking, setAsking] = useState(false)
  useEffect(() => {
    if (!isAsking) return
    const timer = setTimeout(() => { setAsking(false) }, 4000)
    return () => { clearTimeout(timer) }
  }, [isAsking])
  return (
    <View layout={{ alignItems: 'center', gap: 2 }}>
      {isAsking ? <Body size={12.5} tone="dim" align="center">Removes the address, all tokens, extensions, favourites and history from this phone.</Body> : undefined}
      <View layout={{ flexDirection: 'row' }}>
        <TextButton title={isAsking ? 'Yes, sign out' : 'Sign out'} tone="red" onPress={() => { if (isAsking) store.signOut(); else setAsking(true) }} />
        {isAsking ? <TextButton title="Keep" tone="dim" onPress={() => { setAsking(false) }} /> : undefined}
      </View>
    </View>
  )
}

function ThemePicker() {
  const { p, scheme, hairline } = useTheme()
  const theme = useAppState((s) => s.theme)
  const appearance = useAppState((s) => s.appearance)
  return (
    <View layout={{ gap: 12 }}>
      <View layout={{ flexDirection: 'row', gap: 10 }}>
        {THEMES.map((option) => {
          const c = option[scheme]
          const isSelected = option.id === theme
          return (
            <Press key={option.id} label={`${option.name} theme`} isSelected={isSelected} onPress={() => { store.setTheme(option.id as ThemeId) }}
              layout={{ flex: 1, gap: 6, alignItems: 'center' }}>
              <View layout={{ height: 62, alignSelf: 'stretch', padding: 8, justifyContent: 'space-between', borderWidth: isSelected ? 2 : 1 }}
                style={{ background: c.bg, cornerRadius: 14, borderColor: isSelected ? p.accentHi : hairline }}>
                <View layout={{ height: 18 }} style={{ background: c.surface, cornerRadius: 5 }} />
                <View layout={{ flexDirection: 'row', gap: 4 }}>
                  {[c.accentHi, c.label, c.extra].map((color, i) => <View key={i} layout={{ flex: 1, height: 6 }} style={{ background: color, cornerRadius: 3 }} />)}
                </View>
              </View>
              <Display size={10.5} color={isSelected ? p.text : p.faint}>{option.name}</Display>
            </Press>
          )
        })}
      </View>
      <Segmented isWide value={appearance} onChange={(id) => { store.setAppearance(id) }}
        options={[{ id: 'system', title: 'System' }, { id: 'light', title: 'Light' }, { id: 'dark', title: 'Dark' }]} />
    </View>
  )
}

export function ExtensionPage({ route }: { route: { params: { id: string } } }) {
  const nav = useNav()
  const { p } = useTheme()
  const extension = extensionById(route.params.id)
  const config = useAppState((s) => s.extensions[route.params.id])
  const values = useRef<Record<string, string>>({ ...config?.values })
  const [isBusy, setBusy] = useState(false)
  /** A new number gives a list field a fresh, empty start after its entry was saved. */
  const [saves, setSaves] = useState(0)
  const [message, setMessage] = useState<{ text: string; isError: boolean }>()
  if (!extension) return <Page title="extension" onBack={() => { nav.goBack() }}><Notice message="This extension is not in the app." /></Page>
  const save = async () => {
    setBusy(true)
    setMessage(undefined)
    try {
      const summary = await store.saveExtension(extension.id, values.current)
      for (const field of extension.fields) if (field.isList) values.current[field.key] = ''
      setSaves((n) => n + 1)
      if (extension.provides === 'triage') {
        setMessage({ text: `Connected to ${summary}. Open an alert to ask it.`, isError: false })
        return
      }
      const machines = (await store.session(extension.id)?.resources()) ?? []
      const count = machines.length
      setMessage(count > 0
        ? { text: extension.fields.some((f) => f.isList) ? `Connected: ${summary}` : `Connected to ${summary}, ${count} machines. ${machines.every((m) => m.isViewOnly) ? 'The token may look at them, but not act yet.' : 'Open Fleet and tap one: its buttons are at the top.'}`, isError: false }
        : { text: `Connected to ${summary}, but the token can see no machines. Check its permissions.`, isError: true })
    } catch (error) {
      if (!isAbort(error)) setMessage({ text: error instanceof Error ? error.message : String(error), isError: true })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Page title={extension.name} onBack={() => { nav.goBack() }}>
      <Card>
        <View layout={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
          <Icon name="bolt.fill" size={18} color={p.accentHi} />
          <Body layout={{ flex: 1, flexShrink: 1 }} tone="dim">{extension.summary}</Body>
        </View>
      </Card>
      {config && extension.provides === 'controls' ? <Access id={extension.id} /> : undefined}
      {extension.fields.filter((f) => f.isList).map((field) => {
        const entries = store.listEntries(extension.id, field.key)
        return entries.length > 0 ? (
          <Section key={field.key} title="paired" detail={String(entries.length)}>
            <Card padding={0}>
              {entries.map((entry, i) => (
                <View key={entry.id}>
                  {i > 0 ? <Divider /> : undefined}
                  <View layout={{ flexDirection: 'row', alignItems: 'center', paddingRight: 6 }}>
                    <View layout={{ flex: 1, flexShrink: 1 }}><Row title={entry.title} subtitle={entry.subtitle} /></View>
                    <TextButton title="Remove" tone="red" onPress={() => { store.removeListEntry(extension.id, field.key, entry.id) }} />
                  </View>
                </View>
              ))}
            </Card>
          </Section>
        ) : undefined
      })}
      {extension.fields.map((field) => {
        const initial = field.secret ? '' : config?.values[field.key] ?? field.defaultValue ?? ''
        if (!field.secret) values.current[field.key] ??= initial
        const placeholder = field.isList ? field.placeholder ?? '' : field.secret && config ? 'Saved. Leave blank to keep it' : field.placeholder ?? ''
        return (
          <Field key={field.isList ? `${field.key}:${saves}` : field.key} title={field.label} label={field.label} secret={field.secret} placeholder={placeholder} defaultValue={initial}
            {...(field.help ? { help: field.help } : {})} {...(field.key === 'baseURL' ? { keyboard: 'url' as const } : {})}
            onChange={(text) => { values.current[field.key] = text }} />
        )
      })}
      <Button title={config ? 'Save' : 'Connect'} isPrimary isBusy={isBusy} onPress={() => { void save() }} />
      {message ? (message.isError ? <Notice tone="red" message={message.text} /> : <Body tone="green" align="center">{message.text}</Body>) : undefined}
      {config ? (
        <View layout={{ alignItems: 'center' }}>
          <TextButton title={extension.fields.some((f) => f.isList) ? 'Turn off and remove all keys' : 'Turn off and remove its token'} tone="red" onPress={() => { store.removeExtension(extension.id); nav.goBack() }} />
        </View>
      ) : undefined}
    </Page>
  )
}

/** What a connected extension is good for right now, and the way there. */
function Access({ id }: { id: string }) {
  const nav = useNav()
  const { p } = useTheme()
  const resources = useResources(id)
  const list = resources.data?.list
  const open = list?.filter((r) => !r.isViewOnly).length ?? 0
  if (resources.error) return <Notice message={resources.error.message} onRetry={resources.reload} />
  return (
    <Card padding={0}>
      <Row title={list && list.some((r) => r.host !== undefined) ? 'Show everything' : 'Show its machines'} value={list ? String(list.length) : ''} onPress={() => { nav.push('Resources', { extensionId: id }) }} />
      {list && list.length > 0 && resources.data?.session.unlock ? (
        <View>
          <Divider />
          {open === list.length
            ? <Row title="Reboot, stop and start" value="unlocked" valueColor={p.green} />
            : <Row title="Reboot, stop and start" value={open === 0 ? 'locked' : `${open} of ${list.length}`} valueColor={p.orange} subtitle="See how to unlock them" onPress={() => { nav.push('Unlock', { extensionId: id }) }} />}
        </View>
      ) : undefined}
    </Card>
  )
}
