import { useEffect, useMemo, useState } from 'react'
import { View } from 'nitro-ui-renderer'
import { needsAttention } from '../core/alerts'
import { fleetHeadline, fleetHistory, fleetOrder, type FleetHistory, type HostHistory } from '../core/fleet'
import type { HostSummary } from '../core/types'
import { widgetData } from '../core/widget'
import { isDemo } from '../demo'
import { format } from '../core/units'
import { kit, store } from '../state/device'
import { useAppState, useLoad } from '../state/hooks'
import { ageNote, isStale, useAlerts, useHosts } from '../state/queries'
import { loadColor, themeById } from '../theme/themes'
import { Sparkline } from '../ui/charts'
import { Card, Dot, Empty, Field, Icon, Loading, Meter, Notice, Page, Section, Segmented } from '../ui/parts'
import { Press, TextButton } from '../ui/press'
import { Body, Display, Figure } from '../ui/text'
import { useTheme } from '../ui/theme'
import { explain } from './errors'
import { machineOf, ResourceList, useControls } from './Controls'
import { ExtensionRow, unmeasured } from './Resources'
import { useNav } from './routes'

type Layout = 'graphs' | 'list'

export function Fleet() {
  const nav = useNav()
  const { p } = useTheme()
  const settings = useAppState((s) => s.settings)
  const controls = useControls()
  const favourites = useAppState((s) => s.favourites.hosts)
  const [layout, setLayout] = useState<Layout>('graphs')
  const [search, setSearch] = useState('')
  const [forgotten, setForgotten] = useState(0)

  const hosts = useHosts()
  const alerts = useAlerts()
  const history = useLoad('fleet-history', (api, signal) => fleetHistory(api, settings?.hostLabel ?? 'host', Date.now(), signal), { isShared: true })

  const all = useMemo(
    () => (hosts.data ? fleetOrder(store.withKnownHosts(hosts.data.fetched, hosts.data.source), favourites) : undefined),
    [hosts.data, forgotten, favourites])
  const shown = all?.filter((h) => h.name.toLowerCase().includes(search.trim().toLowerCase())) ?? []
  // Unknown is not zero: a count that could not be read, or is from before, must not calm anyone.
  const attention = alerts.error || isStale(alerts) ? undefined : alerts.data?.filter((a) => needsAttention(a.state)).length
  const theme = useAppState((s) => s.theme)
  useEffect(() => {
    // Example data must not pass for the user's own machines on the home screen.
    if (all === undefined || hosts.isSaved || hosts.loadedAt === undefined || isDemo(settings?.baseURL)) return
    kit.setWidgetData(widgetData(all, attention, history.data?.total, themeById(theme), hosts.loadedAt))
  }, [all, attention, history.data, theme])

  const names = all?.map((h) => h.name)
  const others = names ? controls.map((c) => ({ extension: c.extension, list: unmeasured(c, names, search.trim().toLowerCase()) })).filter((o) => o.list.length > 0) : []
  /** The way from a machine's card straight to its buttons. */
  const powerOf = (host: string) => {
    for (const control of controls) {
      const machine = machineOf(control, host)
      if (machine) return { onPower: () => { nav.push('Resource', { extensionId: control.extension.id, id: machine.id, name: machine.name }) } }
    }
    return {}
  }

  return (
    <Page title="fleet" hasDock
      right={<Segmented value={layout} onChange={setLayout} options={[{ id: 'graphs', title: 'Graphs' }, { id: 'list', title: 'List' }]} />}>
      {hosts.error ? <Notice message={explain(hosts.error) + ageNote(hosts)} onRetry={hosts.reload} /> : undefined}
      {!hosts.error && isStale(hosts) ? <Notice message={`Checking now.${ageNote(hosts)}`} /> : undefined}
      {!hosts.error && alerts.error ? <Notice message={`Alerts could not be read. ${explain(alerts.error)}`} onRetry={alerts.reload} /> : undefined}
      {all === undefined
        ? (hosts.error ? undefined : <Loading what="machines" />)
        : all.length === 0
          ? <Empty title="no machines" message="Grafana returned no hosts. The host label in Settings may be wrong." />
          : <Summary hosts={all} alerts={attention} history={history.data} />}
      {controls.map((c) => <ExtensionRow key={c.extension.id} control={c} />)}
      {all && all.length > 6 ? <Field label="Search machines" placeholder="Search machines" returnKey="search" onChange={setSearch} /> : undefined}
      {all && all.length > 0 && shown.length === 0 && others.length === 0 ? <Empty title="no match" message={`No machine is called “${search.trim()}”.`} /> : undefined}
      {layout === 'graphs'
        ? shown.map((host) => (
          <HostCard key={host.name} host={host} isFavourite={favourites.includes(host.name)} history={history.data} onPress={() => { nav.push('Host', { name: host.name }) }}
            onForget={() => { store.forgetHost(host.name); setForgotten((n) => n + 1) }}
            {...powerOf(host.name)} />
        ))
        : shown.length > 0 ? (
          <Card padding={0}>
            {shown.map((host, i) => <HostLine key={host.name} host={host} isFirst={i === 0} onPress={() => { nav.push('Host', { name: host.name }) }} />)}
          </Card>
        ) : undefined}
      {others.map(({ extension, list }) => (
        <Section key={extension.id} title={`more in ${extension.name}`} detail={String(list.length)}><ResourceList extensionId={extension.id} list={list} /></Section>
      ))}
      {hosts.loadedAt === undefined || hosts.error ? undefined : <Body size={11.5} tone="faint" align="center" color={p.faint}>{`Updates every ${store.getState().refreshSeconds} s`}</Body>}
    </Page>
  )
}

function Summary({ hosts, alerts, history }: { hosts: HostSummary[]; alerts: number | undefined; history: FleetHistory | undefined }) {
  const { p } = useTheme()
  const { mood, text } = fleetHeadline(hosts, alerts)
  const color = { calm: p.green, busy: p.orange, trouble: p.red }[mood]
  const up = hosts.filter((h) => h.isUp).length
  const now = history?.total?.points.at(-1)?.value
  return (
    <Card gap={12}>
      <Display size={26} color={mood === 'calm' ? p.text : color} lines={2}>{text}</Display>
      <View layout={{ flexDirection: 'row', gap: 16, flexWrap: 'wrap' }}>
        <Count dot={p.green} value={up} title="up" />
        <Count dot={hosts.length > up ? p.red : p.faint} value={hosts.length - up} title="down" />
        <Count dot={alerts ? p.orange : p.faint} value={alerts} title="alerts" />
      </View>
      {history?.total ? (
        <View layout={{ gap: 4 }}>
          <Sparkline series={[history.total]} colors={[p.accentHi]} from={history.from} to={history.to} height={44}
            label={`Average CPU over the last hour, now ${format(now ?? NaN, 'percent', 0)}`} />
          <Figure size={10.5} tone="faint">{`average cpu ${format(now ?? NaN, 'percent', 0)} · last hour`}</Figure>
        </View>
      ) : undefined}
    </Card>
  )
}
function Count({ dot, value, title }: { dot: string; value: number | undefined; title: string }) {
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <Dot color={dot} isHollow={value === undefined} />
      <Figure>{value === undefined ? '?' : String(value)}</Figure>
      <Body size={12.5} tone="dim">{title}</Body>
    </View>
  )
}

function detail(host: HostSummary, history: HostHistory | undefined): string {
  if (host.isRemembered) return 'not reporting'
  if (!host.isUp) return 'offline'
  return [
    history?.celsius === undefined ? undefined : `${Math.round(history.celsius)}°c`,
    host.uptimeSeconds === undefined ? undefined : `up ${format(host.uptimeSeconds, 'dtdurations', 0)}`,
  ].filter(Boolean).join(' · ')
}

function HostCard({ host, isFavourite, history, onPress, onForget, onPower }: {
  host: HostSummary; isFavourite: boolean; history: FleetHistory | undefined; onPress: () => void; onForget: () => void; onPower?: () => void
}) {
  const { p, hairline } = useTheme()
  const mine = history?.byHost[host.name]
  const lines = [mine?.cpu, mine?.memory].filter((s) => s !== undefined)
  const percent = (value: number | undefined) => (value === undefined ? '-' : format(value, 'percent', 0))
  const label = `${host.name}, ${detail(host, mine) || 'up'}, CPU ${percent(host.cpuPercent)}, memory ${percent(host.memoryPercent)}, disk ${percent(host.rootDiskPercent)}`
  return (
    <View layout={{ gap: onPower ? 1 : 7 }}>
      <View layout={{ flexDirection: 'row', alignItems: 'center' }}>
        <Press label={label} onPress={onPress} layout={{ flex: 1, minHeight: onPower ? 44 : 24, flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 4 }}>
          <Dot color={host.isUp ? p.green : p.red} />
          <Display size={13} tone="label" layout={{ flexShrink: 1 }}>{host.name}</Display>
          {isFavourite ? <Icon name="star.fill" size={9} color={p.accentHi} /> : undefined}
          <View layout={{ flex: 1 }} />
          <Figure size={11.5} color={host.isUp ? p.faint : p.red}>{detail(host, mine)}</Figure>
          {onPower ? undefined : <Icon name="chevron.right" size={10} color={p.faint} />}
        </Press>
        {onPower ? (
          <Press label={`Controls for ${host.name}`} onPress={onPower} layout={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
            <View layout={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center', borderWidth: 1 }} style={{ background: p.surface, borderColor: hairline, cornerRadius: 16 }}>
              <Icon name="power" size={14} color={p.accentHi} />
            </View>
          </Press>
        ) : undefined}
      </View>
      {host.isUp ? (
        <Press label={`${host.name}, charts`} onPress={onPress}>
          <Card gap={8}>
            <View layout={{ flexDirection: 'row', gap: 14 }}>
              <Reading title="cpu" value={host.cpuPercent} />
              <Reading title="mem" value={host.memoryPercent} plain={p.label} />
              <Reading title="disk" value={host.rootDiskPercent} plain={p.dim} />
            </View>
            {history && lines.length > 0 ? (
              <Sparkline series={lines} colors={mine?.cpu ? [p.accentHi, p.label] : [p.label]} from={history.from} to={history.to} max={100} label="CPU and memory, last hour" />
            ) : undefined}
          </Card>
        </Press>
      ) : undefined}
      {host.isRemembered ? (
        <Card padding={6}>
          <View layout={{ flexDirection: 'row', alignItems: 'center', paddingLeft: 8 }}>
            <Body size={13} tone="dim" layout={{ flex: 1, flexShrink: 1 }}>Grafana has no recent data from it.</Body>
            <TextButton title="Forget" tone="red" onPress={() => { kit.haptic('warning'); onForget() }} />
          </View>
        </Card>
      ) : undefined}
    </View>
  )
}
/** `plain` is the colour while the value is normal, matching its line in the chart. */
function Reading({ title, value, plain }: { title: string; value: number | undefined; plain?: string }) {
  const { p } = useTheme()
  const isNormal = value === undefined || value < 75
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'baseline', gap: 5 }}>
      <Body size={12} tone="dim">{title}</Body>
      <Figure color={isNormal && plain ? plain : loadColor(value, p)}>{value === undefined ? '-' : format(value, 'percent', 0)}</Figure>
    </View>
  )
}
function HostLine({ host, isFirst, onPress }: { host: HostSummary; isFirst: boolean; onPress: () => void }) {
  const { p, divider } = useTheme()
  const values = [host.cpuPercent, host.memoryPercent, host.rootDiskPercent]
  return (
    <View>
      {isFirst ? undefined : <View layout={{ height: 1, marginHorizontal: 14 }} style={{ background: divider }} />}
      <Press label={`${host.name}, ${host.isUp ? 'up' : 'down'}`} onPress={onPress}
        layout={{ minHeight: 50, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14 }}>
        <Dot color={host.isUp ? p.green : p.red} />
        <Body weight="medium" lines={1} layout={{ flex: 1, flexShrink: 1 }}>{host.name}</Body>
        {host.isUp ? values.map((value, i) => (
          <View key={i} layout={{ width: 44, gap: 4 }}>
            <Figure size={11} align="end" color={value !== undefined && value >= 75 ? loadColor(value, p) : p.dim}>{value === undefined ? '-' : format(value, 'percent', 0)}</Figure>
            <Meter percent={value} color={loadColor(value, p)} />
          </View>
        )) : <Figure tone="red">{host.isRemembered ? 'not reporting' : 'offline'}</Figure>}
      </Press>
    </View>
  )
}
