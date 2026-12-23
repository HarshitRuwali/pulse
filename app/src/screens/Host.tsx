import { useState } from 'react'
import { View } from 'nitro-ui-renderer'
import { hostCharts, hostSelector, type HostChart } from '../core/hostCharts'
import { rangeSeconds, rangeStep, TIME_RANGES, type TimeRange } from '../core/timeRange'
import type { HostSummary, Series } from '../core/types'
import { format } from '../core/units'
import { store } from '../state/device'
import { useAppState, useLoad } from '../state/hooks'
import { ageNote, useAlerts, useHosts } from '../state/queries'
import { Plot } from '../ui/charts'
import { Button } from '../ui/press'
import { Card, Dot, Loading, Notice, Page, Section, Segmented, Star } from '../ui/parts'
import { Body, Display, Figure } from '../ui/text'
import { useTheme } from '../ui/theme'
import { VitalsCard } from '../ui/vitals'
import { AlertRows } from './Alerts'
import { HostControls, HostLink, isHosted, useControls } from './Controls'
import { explain } from './errors'
import { useNav } from './routes'

export function Host({ route }: { route: { params: { name: string } } }) {
  const nav = useNav()
  const { name } = route.params
  const { p } = useTheme()
  const [range, setRange] = useState<TimeRange>('1h')
  const settings = useAppState((s) => s.settings)
  const controls = useControls()
  const isFavourite = useAppState((s) => s.favourites.hosts.includes(name))
  const label = settings?.hostLabel ?? 'host'
  const selector = hostSelector(label, name)

  const hosts = useHosts()
  const alerts = useAlerts()
  const known = hosts.data ? store.withKnownHosts(hosts.data.fetched, hosts.data.source) : []
  const host = known.find((h) => h.name === name)
  const names = known.map((h) => h.name)
  const mine = alerts.data?.filter((a) => a.labels[label] === name && a.state !== 'normal') ?? []

  return (
    <Page title={name} onBack={() => { nav.goBack() }}
      right={<Star name={name} isOn={isFavourite} onPress={() => { store.toggleFavourite('hosts', name) }} />}>
      {hosts.error ? <Notice message={explain(hosts.error) + ageNote(hosts)} onRetry={hosts.reload} /> : undefined}
      {!hosts.error && hosts.isSaved ? <Notice message={`Checking now.${ageNote(hosts)}`} /> : undefined}
      {!hosts.data && !hosts.error ? <Loading what="machine" /> : undefined}
      {controls.filter((c) => !isHosted(c)).map((c) => <HostControls key={c.extension.id} control={c} host={name} hosts={names} />)}
      {hosts.data ? <Vitals host={host} /> : undefined}
      {mine.length > 0 ? <Section title="alerts" detail={String(mine.length)}><AlertRows alerts={mine} onHost /></Section> : undefined}
      {controls.filter(isHosted).map((c) => <HostControls key={c.extension.id} control={c} host={name} hosts={names} />)}
      <Segmented isWide value={range} onChange={setRange} options={TIME_RANGES.map((id) => ({ id, title: id }))} />
      {hostCharts(selector, rangeStep(range)).map((chart) => (
        <HostPlot key={chart.title} chart={chart} host={name} range={range} />
      ))}
      {settings?.lokiUID ? <Button title="Logs" onPress={() => { nav.push('Logs', { query: `{${selector}}`, title: name }) }} /> : undefined}
      {host && Object.keys(host.extraLabels).length > 0 ? (
        <Section title="about">
          <Card gap={8}>
            {Object.entries(host.extraLabels).sort().map(([key, value]) => (
              <View key={key} layout={{ flexDirection: 'row', gap: 12 }}>
                <Body size={12.5} tone="faint" layout={{ flex: 1 }}>{key}</Body>
                <Figure size={11.5} color={p.dim} align="end" lines={2} layout={{ flexShrink: 1 }}>{value}</Figure>
              </View>
            ))}
          </Card>
        </Section>
      ) : undefined}
      {controls.map((c) => <HostLink key={c.extension.id} control={c} host={name} hosts={names} />)}
    </Page>
  )
}

function Vitals({ host }: { host: HostSummary | undefined }) {
  const { p } = useTheme()
  if (!host?.isUp) {
    return (
      <Card gap={8}>
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Dot color={p.red} />
          <Display size={20} color={p.red}>{!host || host.isRemembered ? 'not reporting' : 'offline'}</Display>
        </View>
        <Body size={13.5} tone="dim">{!host || host.isRemembered ? 'Grafana has had no data from it for weeks.' : 'Prometheus can’t reach it right now.'}</Body>
      </Card>
    )
  }
  const meters: [string, number | undefined][] = [['cpu', host.cpuPercent], ['memory', host.memoryPercent], ['root disk', host.rootDiskPercent]]
  const facts: [string, string][] = [
    ['load', host.load1 === undefined ? '-' : host.load1.toFixed(2)],
    ['cores', host.cpuCount === undefined ? '-' : String(host.cpuCount)],
    ['up', host.uptimeSeconds === undefined ? '-' : format(host.uptimeSeconds, 'dtdurations', 0)],
  ]
  return (
    <VitalsCard meters={meters} facts={facts} />
  )
}

function HostPlot({ chart, host, range }: { chart: HostChart; host: string; range: TimeRange }) {
  const data = useLoad(`host:${host}:${chart.title}:${range}`, async (api, signal) => {
    const to = Date.now()
    const from = to - rangeSeconds(range) * 1000
    const found = await Promise.all(chart.queries.map((q) => api.promRange(q.expr, from, to, rangeStep(range), signal)))
    const series: Series[] = found.flatMap((list, i) => list.map((s) => ({ ...s, name: chart.queries[i]?.name ?? s.name })))
    return { series, from, to }
  })
  const last = data.data?.series[0]?.points.at(-1)?.value
  return (
    <Section title={chart.title} {...(last === undefined ? {} : { detail: format(last, chart.unit) })}>
      <Card>
        {data.error ? <Notice message={explain(data.error)} onRetry={data.reload} /> : undefined}
        {data.data
          ? data.data.series.length > 0
            ? <Plot {...data.data} unit={chart.unit} label={chart.title} {...(chart.unit === 'percent' ? { min: 0, max: 100 } : {})} />
            : <Body size={13} tone="faint">No data in this range.</Body>
          : data.error ? undefined : <Loading what={chart.title} />}
      </Card>
    </Section>
  )
}
