import { useState } from 'react'
import { View } from 'nitro-ui-renderer'
import { clock } from '../core/clock'
import { hostSelector } from '../core/hostCharts'
import { rangeSeconds, TIME_RANGES, type TimeRange } from '../core/timeRange'
import { useAppState, useLoad } from '../state/hooks'
import { Button } from '../ui/press'
import { Card, Divider, Empty, Field, Loading, Notice, Page, Row, Section, Segmented } from '../ui/parts'
import { Figure } from '../ui/text'
import { useTheme } from '../ui/theme'
import { explain } from './errors'
import { useNav } from './routes'

const LIMIT = 300

export function Logs() {
  const nav = useNav()
  const [query, setQuery] = useState('')
  const hostLabel = useAppState((s) => s.settings?.hostLabel) ?? 'host'
  const hasLoki = useAppState((s) => s.settings?.lokiUID !== undefined)
  const hosts = useLoad('hosts-names', async (api, signal) => (await api.hosts(signal)).map((h) => h.name))
  const run = () => { if (query.trim() !== '') nav.push('Logs', { query: query.trim(), title: 'query' }) }
  if (!hasLoki) {
    return <Page title="logs" hasDock><Empty title="no loki" message="Grafana has no Loki datasource this token can use." /></Page>
  }
  return (
    <Page title="logs" hasDock>
      <Field label="LogQL query" title="LogQL" placeholder={`{${hostLabel}="..."} |= "error"`} returnKey="go" onChange={setQuery} onSubmit={run} />
      <Button title="Run" isPrimary isEnabled={query.trim() !== ''} onPress={run} />
      {hosts.error ? <Notice message={explain(hosts.error)} onRetry={hosts.reload} /> : undefined}
      {!hosts.data && !hosts.error ? <Loading what="machines" /> : undefined}
      {hosts.data?.length ? (
        <Section title="by machine">
          <Card padding={0}>
            {hosts.data.map((name, i) => (
              <View key={name}>
                {i > 0 ? <Divider /> : undefined}
                <Row title={name} onPress={() => { nav.push('Logs', { query: `{${hostSelector(hostLabel, name)}}`, title: name }) }} />
              </View>
            ))}
          </Card>
        </Section>
      ) : undefined}
    </Page>
  )
}

export function LogsPage({ route }: { route: { params: { query: string; title: string } } }) {
  const nav = useNav()
  const { p } = useTheme()
  const { query, title } = route.params
  const [range, setRange] = useState<TimeRange>('1h')
  const [filter, setFilter] = useState('')
  const logs = useLoad(`logs:${range}:${query}`, (api, signal) => {
    const now = Date.now()
    return api.lokiRange(query, now - rangeSeconds(range) * 1000, now, LIMIT, signal)
  })
  const wanted = filter.trim().toLowerCase()
  const lines = [...(logs.data ?? [])].sort((a, b) => b.date - a.date).filter((l) => l.line.toLowerCase().includes(wanted))
  return (
    <Page title={title} onBack={() => { nav.goBack() }}>
      <Segmented isWide value={range} onChange={setRange} options={TIME_RANGES.map((id) => ({ id, title: id }))} />
      <Field label="Filter loaded lines" placeholder="Filter loaded lines" returnKey="search" onChange={setFilter} />
      {logs.error ? <Notice message={explain(logs.error)} onRetry={logs.reload} /> : undefined}
      {!logs.data && !logs.error ? <Loading what="logs" /> : undefined}
      {logs.data && lines.length === 0 ? <Empty title="nothing here" message="Try a longer range or another filter." /> : undefined}
      {lines.length > 0 ? (
        <Card padding={12} gap={9}>
          {lines.slice(0, LIMIT).map((line, i) => {
            const tone = level(line.line)
            return (
              <View key={`${line.date}:${i}`} layout={{ gap: 2 }}>
                <Figure size={10} tone="faint">{`${clock(line.date, rangeSeconds(range) * 1000)}:${String(new Date(line.date).getSeconds()).padStart(2, '0')}`}</Figure>
                <Figure size={11.5} lines={0} color={tone === 'error' ? p.red : tone === 'warn' ? p.orange : p.dim}>{line.line.slice(0, 2000)}</Figure>
              </View>
            )
          })}
        </Card>
      ) : undefined}
    </Page>
  )
}

function level(line: string): 'error' | 'warn' | undefined {
  // Words count only in capitals: "0 errors" is not a problem.
  if (/\blevel[=:]\s*"?(error|fatal|crit)/i.test(line) || /\b(ERROR|FATAL|CRITICAL)\b/.test(line)) return 'error'
  return /\blevel[=:]\s*"?warn/i.test(line) || /\bWARN(ING)?\b/.test(line) ? 'warn' : undefined
}
