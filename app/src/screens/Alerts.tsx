import { useState } from 'react'
import { View } from 'nitro-ui-renderer'
import { Linking } from 'nitro-links'
import { groupAlerts } from '../core/alerts'
import type { AlertInstance } from '../core/types'
import { format } from '../core/units'
import { useAppState } from '../state/hooks'
import { ageNote, isStale, useAlerts } from '../state/queries'
import { Button, TextButton } from '../ui/press'
import { Card, Divider, Empty, Loading, Notice, Page, Row, Section } from '../ui/parts'
import { Body, Display } from '../ui/text'
import { useTheme } from '../ui/theme'
import { HostControls, useControls } from './Controls'
import { explain } from './errors'
import { useNav } from './routes'
import { Triage } from './Triage'

export function useAlertColor() {
  const { p } = useTheme()
  return (alert: AlertInstance) =>
    ({ firing: p.red, error: p.red, nodata: p.orange, pending: p.yellow, normal: p.green })[alert.state]
}
function age(since: number | undefined): string {
  return since === undefined || since > Date.now() ? '' : format((Date.now() - since) / 1000, 'dtdurations', 0)
}

/** `onHost`: the list is on a machine's own page, so its name is left out. */
export function AlertRows({ alerts, onHost = false }: { alerts: AlertInstance[]; onHost?: boolean }) {
  const nav = useNav()
  const color = useAlertColor()
  const hostLabel = useAppState((s) => s.settings?.hostLabel) ?? 'host'
  // Every row is a real native view, and thousands of them stop the app.
  const [limit, setLimit] = useState(40)
  return (
    <Card padding={0}>
      {alerts.slice(0, limit).map((alert, i) => (
        <View key={alert.id}>
          {i > 0 ? <Divider /> : undefined}
          <Row title={alert.name} dot={color(alert)} value={age(alert.activeSince)}
            subtitle={[onHost ? undefined : alert.labels[hostLabel], alert.annotations['summary']].filter(Boolean).join(' · ')}
            onPress={() => { nav.push('Alert', { alert }) }} />
        </View>
      ))}
      {alerts.length > limit ? (
        <View layout={{ alignItems: 'center' }}>
          <TextButton title={`Show more (${alerts.length - limit} left)`} onPress={() => { setLimit(limit + 80) }} />
        </View>
      ) : undefined}
    </Card>
  )
}

export function Alerts() {
  const alerts = useAlerts()
  const groups = alerts.data ? groupAlerts(alerts.data) : undefined
  const isQuiet = groups && groups.firing.length + groups.broken.length + groups.pending.length === 0
  return (
    <Page title="alerts" hasDock>
      {alerts.error ? <Notice message={explain(alerts.error) + ageNote(alerts)} onRetry={alerts.reload} /> : undefined}
      {!groups && !alerts.error ? <Loading what="alerts" /> : undefined}
      {!alerts.error && isStale(alerts) ? <Notice message={`Checking now.${ageNote(alerts)}`} /> : undefined}
      {isQuiet && !alerts.error && !isStale(alerts) ? <Empty title="all clear" message="Nothing is firing, pending or failing." /> : undefined}
      {groups?.firing.length ? <Section title="firing" detail={String(groups.firing.length)}><AlertRows alerts={groups.firing} /></Section> : undefined}
      {groups?.broken.length ? <Section title="error or no data" detail={String(groups.broken.length)}><AlertRows alerts={groups.broken} /></Section> : undefined}
      {groups?.pending.length ? <Section title="pending" detail={String(groups.pending.length)}><AlertRows alerts={groups.pending} /></Section> : undefined}
    </Page>
  )
}

export function AlertPage({ route }: { route: { params: { alert: AlertInstance } } }) {
  const nav = useNav()
  const { alert } = route.params
  const color = useAlertColor()
  const controls = useControls()
  const hostLabel = useAppState((s) => s.settings?.hostLabel) ?? 'host'
  const host = alert.labels[hostLabel]
  const runbook = alert.annotations['runbook_url']
  const [linkError, setLinkError] = useState<string>()
  const state = { firing: 'firing', pending: 'pending', normal: 'normal', nodata: 'no data', error: 'error' }[alert.state]
  return (
    <Page title="alert" onBack={() => { nav.goBack() }}>
      <Card gap={8}>
        <Display size={20} lines={4}>{alert.name}</Display>
        <Body size={13} color={color(alert)} weight="medium">{[state, age(alert.activeSince) && `for ${age(alert.activeSince)}`].filter(Boolean).join(' ')}</Body>
        {alert.annotations['summary'] ? <Body>{alert.annotations['summary']}</Body> : undefined}
        {alert.annotations['description'] ? <Body size={13.5} tone="dim">{alert.annotations['description']}</Body> : undefined}
      </Card>
      {/* No list of what runs on a server here: that belongs on its own page. */}
      {host ? controls.map((c) => <HostControls key={c.extension.id} control={c} host={host} hosts={[]} />) : undefined}
      <Triage alert={alert} />
      {host ? <Button title={`Open ${host}`} onPress={() => { nav.push('Host', { name: host }) }} /> : undefined}
      {runbook && /^https?:\/\//.test(runbook) ? (
        <Button title="Open runbook" onPress={() => { Linking.openURL(runbook).catch(() => { setLinkError('The runbook could not be opened.') }) }} />
      ) : undefined}
      {linkError ? <Notice tone="red" message={linkError} /> : undefined}
      {alert.value ? <Section title="value"><Card><Body size={13} tone="dim">{alert.value}</Body></Card></Section> : undefined}
      <Section title="labels">
        <Card padding={0}>
          {Object.entries(alert.labels).sort().map(([key, value], i) => (
            <View key={key}>{i > 0 ? <Divider /> : undefined}<Row title={value} subtitle={key} /></View>
          ))}
        </Card>
      </Section>
    </Page>
  )
}
