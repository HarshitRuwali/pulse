import { View } from 'nitro-ui-renderer'
import { clock } from '../core/clock'
import type { HistoryEntry } from '../state/store'
import { useAppState } from '../state/hooks'
import { Card, Divider, Empty, Page, Row, Section } from '../ui/parts'
import { useTheme } from '../ui/theme'
import { useNav } from './routes'

const DAY = 86_400_000

/** Everything done from this phone, by day. */
export function HistoryPage() {
  const nav = useNav()
  const { p } = useTheme()
  const history = useAppState((s) => s.history)
  const look: Record<HistoryEntry['result'], [string, string]> = {
    started: ['in progress', p.yellow], succeeded: ['done', p.green], failed: ['failed', p.red], unknown: ['not sure', p.orange], refused: ['not sent', p.faint],
  }
  const startOf = (at: number) => { const d = new Date(at); d.setHours(0, 0, 0, 0); return d.getTime() }
  const today = startOf(Date.now())
  const days: { day: number; entries: HistoryEntry[] }[] = []
  for (const entry of history) {
    const day = startOf(entry.at)
    const last = days.at(-1)
    if (last?.day === day) last.entries.push(entry)
    else days.push({ day, entries: [entry] })
  }
  const title = (day: number) => {
    const d = new Date(day)
    return day === today ? 'today' : today - day <= DAY * 1.1 ? 'yesterday' : `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`
  }
  return (
    <Page title="history" onBack={() => { nav.goBack() }}>
      {history.length === 0 ? <Empty title="nothing yet" message="What you start, reboot or stop from this phone is listed here." /> : undefined}
      {days.map(({ day, entries }) => (
        <Section key={day} title={title(day)}>
          <Card padding={0}>
            {entries.map((entry, i) => (
              <View key={entry.id}>
                {i > 0 ? <Divider /> : undefined}
                <Row title={`${entry.action} ${entry.target}`} dot={look[entry.result][1]} value={look[entry.result][0]} valueColor={look[entry.result][1]}
                  subtitle={[`${clock(entry.at)} · ${entry.via}`, entry.message].filter(Boolean).join('\n')} />
              </View>
            ))}
          </Card>
        </Section>
      ))}
    </Page>
  )
}
