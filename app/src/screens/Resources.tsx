import { useState } from 'react'
import { View } from 'nitro-ui-renderer'
import { sortByName } from '../core/compare'
import { format } from '../core/units'
import { matchResource } from '../extensions/match'
import { extensionById } from '../extensions/registry'
import type { Resource } from '../extensions/types'
import { store } from '../state/device'
import { useAppState, useLoad } from '../state/hooks'
import { Button } from '../ui/press'
import { Card, Divider, Empty, Field, Loading, Notice, Page, Row, Section } from '../ui/parts'
import { Body } from '../ui/text'
import { useTheme } from '../ui/theme'
import { VitalsCard } from '../ui/vitals'
import { ResourceRows, useResources, useStatusColor } from './Controls'
import { useNav } from './routes'

/** On Fleet: the way to everything an extension can act on, including machines Grafana does not know. */
export function ExtensionRow({ id }: { id: string }) {
  const nav = useNav()
  const { p } = useTheme()
  const resources = useResources(id)
  const list = resources.data?.list
  const running = list?.filter((r) => r.status === 'running').length ?? 0
  const value = resources.error ? 'can’t reach it' : list ? `${running} running · ${list.length - running} off` : 'reading...'
  return (
    <Card padding={0}>
      <Row title={extensionById(id)?.name ?? id} value={value} {...(resources.error ? { valueColor: p.orange } : {})}
        onPress={() => { nav.push('Resources', { extensionId: id }) }} />
    </Card>
  )
}

export function ResourcesPage({ route }: { route: { params: { extensionId: string } } }) {
  const nav = useNav()
  const { extensionId } = route.params
  const color = useStatusColor()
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
          <Card padding={0}>
            {list.map((r, i) => (
              <View key={r.id}>
                {i > 0 ? <Divider /> : undefined}
                <Row title={r.name} dot={color(r)} subtitle={[r.detail, r.isProtected ? 'protected' : undefined].filter(Boolean).join(' · ')}
                  value={r.usage ? `${format(r.usage.cpuPercent, 'percent', 0)} cpu` : ''}
                  onPress={() => { nav.push('Resource', { extensionId, id: r.id, name: r.name }) }} />
              </View>
            ))}
          </Card>
        </Section>
      ))}
    </Page>
  )
}

/** One machine as the extension sees it. Works without Grafana knowing the machine at all. */
export function ResourcePage({ route }: { route: { params: { extensionId: string; id: string; name: string } } }) {
  const nav = useNav()
  const { extensionId, id, name } = route.params
  const extension = extensionById(extensionId)
  const links = useAppState((s) => s.extensions[extensionId]?.links)
  const resources = useResources(extensionId)
  const hosts = useLoad('hosts', async (api, signal) => ({ fetched: await api.hosts(signal), source: store.getState().settings }))
  const list = resources.data?.list ?? []
  // Same number but another name is another machine now, not the one that was opened.
  const resource = list.find((r) => r.id === id && r.name === name)
  const host = links && resource ? hosts.data?.fetched.find((h) => matchResource(h.name, list, links)?.id === id) : undefined
  return (
    <Page title={name} onBack={() => { nav.goBack() }}>
      {resources.error ? <Notice message={resources.error.message} onRetry={resources.reload} /> : undefined}
      {!resources.data && !resources.error ? <Loading what="machine" /> : undefined}
      {resources.data && !resource ? <Empty title="it is gone" message="This machine was removed, renamed or moved. Go back and open it again from the list." /> : undefined}
      {resource?.usage ? (
        <VitalsCard meters={[['cpu', resource.usage.cpuPercent], ['memory', resource.usage.memoryPercent]]}
          facts={[['up', format(resource.usage.uptimeSeconds, 'dtdurations', 0)], ['cores', String(resource.usage.cores)]]} />
      ) : undefined}
      {resource && extension && resources.data ? (
        <Section title={extension.name} detail={resource.detail}>
          <Card padding={0}>
            <ResourceRows extensionId={extensionId} session={resources.data.session} resource={resource}
              isFresh={!resources.error} onFinished={resources.reload} />
          </Card>
        </Section>
      ) : undefined}
      {resource && resource.tags.length > 0 ? <Section title="tags"><Card><Body size={13} tone="dim">{resource.tags.join(' · ')}</Body></Card></Section> : undefined}
      {host ? <Button title={`Open ${host.name} in Grafana data`} onPress={() => { nav.push('Host', { name: host.name }) }} /> : undefined}
      {resource && hosts.data && !host ? <Body size={12.5} tone="faint" align="center">Grafana has no metrics for this machine.</Body> : undefined}
    </Page>
  )
}
