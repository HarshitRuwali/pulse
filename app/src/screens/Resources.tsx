import { useState } from 'react'
import { View } from 'nitro-ui-renderer'
import { clock } from '../core/clock'
import { sortByName } from '../core/compare'
import { format } from '../core/units'
import { matchResource } from '../extensions/match'
import { extensionById } from '../extensions/registry'
import type { Resource } from '../extensions/types'
import { store } from '../state/device'
import { useAppState, useLoad } from '../state/hooks'
import { useHosts } from '../state/queries'
import { Plot } from '../ui/charts'
import { Button } from '../ui/press'
import { Card, Divider, Empty, Field, Loading, Notice, Page, Row, Section } from '../ui/parts'
import { Body, Figure } from '../ui/text'
import { useTheme } from '../ui/theme'
import { VitalsCard } from '../ui/vitals'
import { ControlPanel, isHosted, machineOf, ResourceList, snapshotName, useResources, useSaves, type Control } from './Controls'
import { useNav } from './routes'

/** On Fleet: the way to everything an extension can act on. */
export function ExtensionRow({ control }: { control: Control }) {
  const nav = useNav()
  const { p } = useTheme()
  const { extension, resources } = control
  const list = resources.data?.list
  const running = list?.filter((r) => r.status === 'running').length ?? 0
  const value = resources.error ? 'can’t reach it' : list ? `${running} running · ${list.length - running} off` : 'reading...'
  const isLocked = list !== undefined && list.length > 0 && list.every((r) => r.isViewOnly)
  return (
    <Card padding={0}>
      <Row title={extension.name} value={value} {...(resources.error ? { valueColor: p.orange } : {})}
        onPress={() => { nav.push('Resources', { extensionId: extension.id }) }} />
      {isLocked && resources.data?.session.unlock ? (
        <View>
          <Divider />
          <Row title="Reboot, stop and start are locked" subtitle="The token may only look. See how to unlock them." dot={p.orange}
            onPress={() => { nav.push('Unlock', { extensionId: extension.id }) }} />
        </View>
      ) : undefined}
    </Card>
  )
}

/** Machines that no Grafana host is matched to. With them, Fleet shows every machine there is. */
export function unmeasured(control: Control, hosts: readonly string[], search: string): Resource[] {
  if (!control.resources.data || isHosted(control)) return []
  const known = new Set(hosts.map((host) => machineOf(control, host)?.id))
  return sortByName(control.resources.data.list.filter((r) => !known.has(r.id) && `${r.name} ${r.detail}`.toLowerCase().includes(search)))
}

export function ResourcesPage({ route }: { route: { params: { extensionId: string } } }) {
  const nav = useNav()
  const { extensionId } = route.params
  const resources = useResources(extensionId)
  const [search, setSearch] = useState('')
  const wanted = search.trim().toLowerCase()
  const all = resources.data?.list ?? []
  const shown = sortByName(all.filter((r) => [r.name, r.detail, ...r.tags].join(' ').toLowerCase().includes(wanted)))
  const groups: [string, Resource[]][] = [
    ['running', shown.filter((r) => r.status === 'running')],
    ['paused', shown.filter((r) => r.status === 'paused')],
    ['off', shown.filter((r) => r.status === 'stopped')],
    ['unknown', shown.filter((r) => r.status === 'unknown')],
  ]
  return (
    <Page title={extensionById(extensionId)?.name ?? extensionId} onBack={() => { nav.goBack() }}>
      {resources.error ? <Notice message={resources.error.message} onRetry={resources.reload} /> : undefined}
      {!resources.data && !resources.error ? <Loading what="machines" /> : undefined}
      {all.length > 6 ? <Field label="Search machines" placeholder="Name, number or tag" returnKey="search" onChange={setSearch} /> : undefined}
      {resources.data && shown.length === 0 ? (
        all.length === 0
          ? <Empty title="no machines" message="The token works but may not see any machine. Check its permissions." />
          : <Empty title="no match" message="Nothing matches that search." />
      ) : undefined}
      {groups.filter(([, list]) => list.length > 0).map(([title, list]) => (
        <Section key={title} title={title} detail={String(list.length)}>
          <ResourceList extensionId={extensionId} list={list} />
        </Section>
      ))}
    </Page>
  )
}

/** One machine as the extension sees it. Works without Grafana knowing the machine at all. */
export function ResourcePage({ route }: { route: { params: { extensionId: string; id: string; name: string } } }) {
  const nav = useNav()
  const { extensionId, id, name } = route.params
  const links = useAppState((s) => s.extensions[extensionId]?.links)
  const resources = useResources(extensionId)
  const hosts = useHosts()
  const list = resources.data?.list ?? []
  // Same number but another name is another machine now, not the one that was opened.
  const resource = list.find((r) => r.id === id && r.name === name)
  const host = links && resource
    ? hosts.data?.fetched.find((h) => (resource.host === undefined ? matchResource(h.name, list, links)?.id === id : h.name === resource.host))
    : undefined
  return (
    <Page title={name} onBack={() => { nav.goBack() }}>
      {resources.error ? <Notice message={resources.error.message} onRetry={resources.reload} /> : undefined}
      {!resources.data && !resources.error ? <Loading what="machine" /> : undefined}
      {resources.data && !resource ? <Empty title="it is gone" message="This machine was removed, renamed or moved. Go back and open it again from the list." /> : undefined}
      {resource && resources.data ? (
        <ControlPanel extensionId={extensionId} session={resources.data.session} resource={resource}
          isFresh={!resources.error} onFinished={resources.reload} />
      ) : undefined}
      {resource?.usage ? (
        <VitalsCard meters={[['cpu', resource.usage.cpuPercent], ['memory', resource.usage.memoryPercent]]}
          facts={[['up', format(resource.usage.uptimeSeconds, 'dtdurations', 0)], ['cores', String(resource.usage.cores)]]} />
      ) : undefined}
      {resource && resources.data?.session.inspect ? <Details extensionId={extensionId} resource={resource} /> : undefined}
      {resource && resource.tags.length > 0 ? <Section title="tags"><Card><Body size={13} tone="dim">{resource.tags.join(' · ')}</Body></Card></Section> : undefined}
      {host ? <Button title={`Open ${host.name} in Grafana data`} onPress={() => { nav.push('Host', { name: host.name }) }} /> : undefined}
      {resource && hosts.data && !host && resource.host === undefined ? <Body size={12.5} tone="faint" align="center">No Grafana host is matched to this machine. If there is one, open it on Fleet and tap Choose machine.</Body> : undefined}
    </Page>
  )
}

/** What the other system knows about it: the last hour, its hardware and its snapshots. */
function Details({ extensionId, resource }: { extensionId: string; resource: Resource }) {
  const saves = useSaves(extensionId)
  const [taking, setTaking] = useState(false)
  const [problem, setProblem] = useState<string>()
  const found = useLoad(saves === undefined ? undefined : `inspect:${extensionId}:${saves}:${resource.id}`, async (_api, signal) => {
    const session = store.session(extensionId)
    if (!session?.inspect) throw new Error('Its settings no longer work. Open Settings and connect it again.')
    return session.inspect(resource, signal)
  })
  const takeSnapshot = async () => {
    const session = store.session(extensionId)
    if (!session?.snapshot || taking) return
    setTaking(true); setProblem(undefined)
    try {
      const handle = await session.snapshot(resource, snapshotName(Date.now()))
      const state = await handle.poll()
      if (state.state !== 'succeeded') throw new Error(state.state === 'failed' ? state.message : 'The snapshot did not finish. Check the machine before taking another.')
      found.reload()
    } catch (error) { setProblem(error instanceof Error ? error.message : String(error)) }
    finally { setTaking(false) }
  }
  const { from = 0, to = 0, charts = [], facts = [], snapshots = [], problems = [] } = found.data ?? {}
  return (
    <View layout={{ gap: 18 }}>
      {found.error ? <Notice message={found.error.message} onRetry={found.reload} /> : undefined}
      {!found.data && !found.error ? <Loading what="details" /> : undefined}
      {problems.length > 0 ? <Notice message={problems.join(' ')} onRetry={found.reload} /> : undefined}
      {charts.map(({ title, unit, series }) => {
        // A guest that went off keeps its last value, which is not its value now.
        const last = resource.status === 'running' ? series[0]?.points.at(-1)?.value : undefined
        return (
          <Section key={title} title={title} {...(last === undefined ? {} : { detail: format(last, unit) })}>
            <Card>
              <Plot series={series} unit={unit} label={title} from={from} to={to} {...(unit === 'percent' ? { min: 0, max: 100 } : {})} />
            </Card>
          </Section>
        )
      })}
      {facts.length > 0 ? (
        <Section title="hardware">
          <Card gap={8}>
            {facts.map(([name, value]) => (
              <View key={name} layout={{ flexDirection: 'row', gap: 12 }}>
                <Body size={12.5} tone="faint" layout={{ flex: 1 }}>{name}</Body>
                <Figure size={11.5} tone="dim" align="end" lines={2} layout={{ flexShrink: 1 }}>{value}</Figure>
              </View>
            ))}
          </Card>
        </Section>
      ) : undefined}
      <Section title="snapshots" detail={snapshots.length > 0 ? String(snapshots.length) : undefined}>
        <Card padding={0}>
          {store.session(extensionId)?.snapshot ? (
            <Row title={resource.canSnapshot === false ? 'Take a snapshot, locked' : taking ? 'Taking a snapshot...' : 'Take a snapshot'}
              subtitle={resource.canSnapshot === false ? 'The token may only look. See how to unlock it.' : 'With its RAM for a VM, files only for a container.'}
              onPress={() => { void takeSnapshot() }} />
          ) : undefined}
          {snapshots.map((s, i) => (
            <View key={s.name}>
              {(store.session(extensionId)?.snapshot !== undefined || i > 0) ? <Divider /> : undefined}
              <Row title={s.name} value={s.at === undefined ? '' : clock(s.at, Infinity)} />
            </View>
          ))}
        </Card>
        {problem ? <Notice tone="red" message={problem} /> : undefined}
      </Section>
    </View>
  )
}
