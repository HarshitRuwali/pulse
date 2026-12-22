import { useEffect, useRef, useState } from 'react'
import { View } from 'nitro-ui-renderer'
import { Linking } from 'nitro-links'
import { sortByName } from '../core/compare'
import { grafanaColor } from '../core/grafanaColor'
import { legend, parseLabelValuesQuery, substitute, validSelection } from '../core/templateEngine'
import { absoluteThresholds, thresholdColor } from '../core/thresholds'
import { rangeSeconds, rangeStep, TIME_RANGES, type TimeRange } from '../core/timeRange'
import type { DashboardRef, Panel, PanelTarget, Series, TemplateVariable } from '../core/types'
import { format } from '../core/units'
import { store } from '../state/device'
import { useAppState, useLoad } from '../state/hooks'
import { Plot } from '../ui/charts'
import { Press, TextButton } from '../ui/press'
import { Card, Divider, Empty, Field, Icon, Loading, Meter, Notice, Page, Row, Section, Segmented, Star } from '../ui/parts'
import { Body, Display, Figure } from '../ui/text'
import { useTheme } from '../ui/theme'
import { explain } from './errors'
import { useNav } from './routes'

const ALL = '$__all'

export function Boards() {
  const nav = useNav()
  const [search, setSearch] = useState('')
  const boards = useLoad('boards', (api, signal) => api.searchDashboards(undefined, signal))
  const wanted = search.trim().toLowerCase()
  const shown = (boards.data ?? []).filter((b) => [b.title, b.folder ?? '', ...b.tags].join(' ').toLowerCase().includes(wanted))
  const favourites = useAppState((s) => s.favourites.boards)
  const chosen = sortByName(shown.filter((b) => favourites.includes(b.uid)).map((b) => ({ ...b, name: b.title })))
  const folders = sortByName([...new Set(shown.map((b) => b.folder ?? 'General'))].map((name) => ({ name })))
  return (
    <Page title="boards" hasDock>
      <Field label="Search dashboards" placeholder="Search dashboards" returnKey="search" onChange={setSearch} />
      {boards.error ? <Notice message={explain(boards.error)} onRetry={boards.reload} /> : undefined}
      {!boards.data && !boards.error ? <Loading what="dashboards" /> : undefined}
      {boards.data && shown.length === 0 ? <Empty title="no boards" message={wanted ? 'Nothing matches that search.' : 'Grafana has no dashboards this token can see.'} /> : undefined}
      {chosen.length > 0 ? (
        <Section title="favourites">
          <Card padding={0}>
            {chosen.map((board, i) => (
              <View key={board.uid}>
                {i > 0 ? <Divider /> : undefined}
                <Row title={board.title} subtitle={board.folder ?? 'General'} onPress={() => { nav.push('Board', { board }) }} />
              </View>
            ))}
          </Card>
        </Section>
      ) : undefined}
      {folders.map(({ name }) => {
        const inFolder = sortByName(shown.filter((b) => (b.folder ?? 'General') === name).map((b) => ({ ...b, name: b.title })))
        return (
          <Section key={name} title={name} detail={String(inFolder.length)}>
            <Card padding={0}>
              {inFolder.map((board, i) => (
                <View key={board.uid}>
                  {i > 0 ? <Divider /> : undefined}
                  <Row title={board.title} {...(board.tags.length > 0 ? { subtitle: board.tags.join(' · ') } : {})} onPress={() => { nav.push('Board', { board }) }} />
                </View>
              ))}
            </Card>
          </Section>
        )
      })}
    </Page>
  )
}

export function Board({ route }: { route: { params: { board: DashboardRef } } }) {
  const nav = useNav()
  const { board } = route.params
  const isFavourite = useAppState((s) => s.favourites.boards.includes(board.uid))
  const [range, setRange] = useState<TimeRange>('1h')
  const loaded = useLoad(`board:${board.uid}`, (api, signal) => api.dashboard(board.uid, signal))
  const { variables, isReady, error, select } = useVariables(board.uid, loaded.data?.variables, range)
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set())

  const groups: { title: string | undefined; panels: Panel[] }[] = []
  for (const panel of loaded.data?.panels ?? []) {
    if (panel.kind === 'row') continue
    const last = groups.at(-1)
    if (last && last.title === panel.rowTitle) last.panels.push(panel)
    else groups.push({ title: panel.rowTitle, panels: [panel] })
  }
  return (
    <Page title={board.title} onBack={() => { nav.goBack() }}
      right={<Star name={board.title} isOn={isFavourite} onPress={() => { store.toggleFavourite('boards', board.uid) }} />}>
      {loaded.error ? <Notice message={explain(loaded.error)} onRetry={loaded.reload} /> : undefined}
      {error ? <Notice message={`Some variables could not be read. ${explain(error)}`} /> : undefined}
      {variables.map((v) => <VariablePicker key={v.name} variable={v} onSelect={(values) => { select(v.name, values) }} />)}
      <Segmented isWide value={range} onChange={setRange} options={TIME_RANGES.map((id) => ({ id, title: id }))} />
      {!isReady && !loaded.error ? <Loading what="dashboard" /> : undefined}
      {isReady && groups.length === 0 ? <Empty title="empty board" message="This dashboard has no panels." /> : undefined}
      {isReady ? groups.map((group, i) => {
        const key = `${i}:${group.title ?? ''}`
        const isClosed = closed.has(key)
        return (
          <View key={key} layout={{ gap: 14 }}>
            {group.title ? (
              <Press label={group.title} hint={isClosed ? 'Opens this row' : 'Closes this row'} layout={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 4 }}
                onPress={() => { const next = new Set(closed); if (!next.delete(key)) next.add(key); setClosed(next) }}>
                <Display size={14} tone="label">{`${isClosed ? '+' : '-'} ${group.title}`}</Display>
              </Press>
            ) : undefined}
            {isClosed ? undefined : group.panels.map((panel) => <PanelCard key={panel.id} panel={panel} variables={variables} range={range} uid={board.uid} />)}
          </View>
        )
      }) : undefined}
    </Page>
  )
}

/** Looks variables up in order, so a later query can use an earlier choice. */
function useVariables(uid: string, initial: TemplateVariable[] | undefined, range: TimeRange) {
  const connection = useAppState((s) => s.connectionID)
  const [state, setState] = useState<{ variables: TemplateVariable[]; isReady: boolean; error?: Error }>({ variables: [], isReady: false })
  const run = useRef<AbortController>(undefined)
  /** Where a stopped run was, so the next one looks up what it had not reached. */
  const pending = useRef<number>(undefined)
  const current = useRef<TemplateVariable[]>([])

  const resolve = async (start: number) => {
    run.current?.abort()
    const mine = new AbortController()
    run.current = mine
    let failure: Error | undefined
    for (let i = Math.min(start, pending.current ?? start); i < current.current.length; i++) {
      pending.current = i
      const variable = current.current[i]
      const query = variable?.query === undefined ? undefined : parseLabelValuesQuery(variable.query)
      if (!variable || !query) continue
      try {
        const match = query.match === undefined ? undefined : substitute(query.match, current.current, range, rangeStep(range))
        const options = await store.api.promLabelValues(query.label, match, mine.signal)
        if (mine.signal.aborted) return
        const next = { ...variable, options }
        current.current = current.current.map((v, at) => (at === i ? { ...next, current: validSelection(next) } : v))
      } catch (error) {
        if (mine.signal.aborted) return
        failure = error instanceof Error ? error : new Error(String(error))
      }
    }
    pending.current = undefined
    setState({ variables: current.current, isReady: true, ...(failure ? { error: failure } : {}) })
  }

  const hasInitial = initial !== undefined
  useEffect(() => {
    if (!initial) return
    current.current = initial
    pending.current = undefined
    setState({ variables: initial, isReady: false })
    void resolve(0)
    return () => { run.current?.abort() }
    // The dashboard refreshes on a timer; that must not undo the user's choices.
  }, [uid, connection, hasInitial])

  const select = (name: string, values: string[]) => {
    const at = current.current.findIndex((v) => v.name === name)
    if (at < 0) return
    current.current = current.current.map((v, i) => (i === at ? { ...v, current: values } : v))
    setState((s) => ({ ...s, variables: current.current }))
    void resolve(at + 1)
  }
  return { ...state, select }
}

function VariablePicker({ variable, onSelect }: { variable: TemplateVariable; onSelect: (values: string[]) => void }) {
  const { p, hairline } = useTheme()
  const [isOpen, setOpen] = useState(false)
  const isAll = variable.current.includes(ALL)
  const summary = isAll ? 'All' : variable.current.length > 1 ? `${variable.current.length} selected` : variable.current[0] ?? 'None'
  const title = variable.label ?? variable.name
  const options = variable.options.filter((o) => o !== ALL)
  const [search, setSearch] = useState('')
  const matching = options.filter((o) => o.toLowerCase().includes(search.trim().toLowerCase()))
  const toggle = (option: string) => {
    if (!variable.multi) { onSelect([option]); setOpen(false); return }
    const chosen = new Set(isAll ? [] : variable.current)
    if (!chosen.delete(option)) chosen.add(option)
    const ordered = options.filter((o) => chosen.has(o))
    if (ordered.length > 0) onSelect(ordered)
    else if (variable.includeAll) onSelect([ALL])
  }
  return (
    <View layout={{ gap: 8 }}>
      <Press label={`${title}: ${summary}`} hint={isOpen ? 'Closes the choices' : 'Shows the choices'} onPress={() => { setOpen(!isOpen) }}
        layout={{ minHeight: 44, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1 }}
        style={{ background: p.surface, cornerRadius: 12, borderColor: hairline }}>
        <Body size={13} tone="dim">{title}</Body>
        <Figure layout={{ flex: 1, flexShrink: 1 }} align="end">{summary}</Figure>
        <Icon name={isOpen ? 'chevron.up' : 'chevron.down'} size={11} color={p.faint} />
      </Press>
      {isOpen && options.length > 12 ? <Field label={`Search ${title}`} placeholder={`Search ${title}`} returnKey="search" onChange={setSearch} /> : undefined}
      {isOpen ? (
        <Card padding={0}>
          {variable.includeAll ? <Row title="All" isSelected={isAll} showsChevron={false} onPress={() => { onSelect([ALL]); setOpen(false) }} /> : undefined}
          {matching.slice(0, 60).map((option, i) => (
            <View key={option}>
              {i > 0 || variable.includeAll ? <Divider /> : undefined}
              <Row title={option} isSelected={!isAll && variable.current.includes(option)} showsChevron={false} onPress={() => { toggle(option) }} />
            </View>
          ))}
          {matching.length === 0 ? <Row title="No values" /> : undefined}
          {matching.length > 60 ? <Row title={`${matching.length - 60} more`} subtitle="Search to narrow the list" /> : undefined}
        </Card>
      ) : undefined}
    </View>
  )
}

interface PanelValue { name: string; value: number }

function PanelCard({ panel, variables, range, uid }: { panel: Panel; variables: TemplateVariable[]; range: TimeRange; uid: string }) {
  const { p, scheme } = useTheme()
  const settings = useAppState((s) => s.settings)
  const [linkError, setLinkError] = useState(false)
  // PromQL for the chosen Prometheus only. No datasource means the default, taken to be it.
  const isMine = (t: PanelTarget) =>
    (t.datasourceType === undefined || t.datasourceType === 'prometheus')
    && (t.datasourceUID === undefined || t.datasourceUID === settings?.prometheusUID)
  const targets = panel.targets.filter((t) => t.expr !== '' && isMine(t))
  const skipped = panel.targets.filter((t) => t.expr !== '' && !isMine(t))
  const drawsData = panel.kind !== 'text' && panel.kind !== 'unsupported' && panel.kind !== 'row'
  const step = rangeStep(range)
  const queries = targets.map((t) => ({
    refId: t.refId,
    expr: substitute(t.expr, variables, range, step),
    legend: t.legendFormat === undefined ? undefined : substitute(t.legendFormat, variables, range, step),
  }))
  const key = drawsData && queries.length > 0 ? `panel:${uid}:${panel.id}:${range}:${JSON.stringify(queries)}` : undefined

  const data = useLoad(key, async (api, signal) => {
    const to = Date.now()
    const from = to - rangeSeconds(range) * 1000
    const series: Series[] = []
    const values: PanelValue[] = []
    await Promise.all(queries.map(async (q, at) => {
      if (panel.kind === 'timeseries') {
        const found = await api.promRange(q.expr, from, to, step, signal)
        return { at, found }
      }
      return { at, samples: await api.promInstant(q.expr, undefined, signal) }
    })).then((answers) => {
      for (const answer of answers) {
        const q = queries[answer.at]
        if ('found' in answer) for (const s of answer.found ?? []) series.push({ ...s, name: legend(q?.legend, s.labels) ?? s.name })
        else for (const s of answer.samples) {
          const plain = Object.entries(s.labels).filter(([k]) => k !== '__name__').sort().map(([k, v]) => `${k}=${v}`).join(', ')
          values.push({ name: legend(q?.legend, s.labels) ?? (plain || (q?.refId ?? '')), value: s.value })
        }
      }
    })
    return { from, to, series, values }
  })

  const numbers = (data.data?.series.flatMap((s) => s.points.map((v) => v.value)) ?? [])
    .concat(data.data?.values.map((v) => v.value) ?? []).filter((v) => Number.isFinite(v))
  const low = numbers.reduce((a, b) => Math.min(a, b), Infinity)
  const high = numbers.reduce((a, b) => Math.max(a, b), -Infinity)
  const thresholds = absoluteThresholds(panel, numbers.length > 0 ? low : undefined, numbers.length > 0 ? high : undefined)
  const paint = (name: string) => (name === 'text' ? p.text : grafanaColor(name, scheme))
  const figure = (value: number) => format(value, panel.unit, panel.decimals)

  const openInGrafana = settings ? (
    <TextButton title="Open in Grafana" onPress={() => {
      Linking.openURL(`${settings.baseURL}/d/${encodeURIComponent(uid)}?viewPanel=${panel.id}`).catch(() => { setLinkError(true) })
    }} />
  ) : undefined
  const note = skipped.length === 0 ? undefined
    : skipped.every((t) => t.datasourceType === 'loki') ? 'Log queries are not shown in this panel.' : 'Queries for other datasources are not shown in this panel.'

  return (
    <Card gap={10}>
      {panel.title ? <Body size={13.5} weight="semibold">{panel.title}</Body> : undefined}
      {panel.kind === 'text' ? <Body size={13.5} tone="dim">{panel.text ?? ''}</Body> : undefined}
      {panel.kind === 'unsupported' ? <Body size={12.5} tone="faint">This panel type is not drawn in the app.</Body> : undefined}
      {drawsData && targets.length === 0 && skipped.length === 0 ? <Body size={12.5} tone="faint">This panel has no query.</Body> : undefined}
      {data.error ? <Notice message={explain(data.error)} onRetry={data.reload} /> : undefined}
      {key && !data.data && !data.error ? <Loading what="panel" /> : undefined}
      {data.data && data.data.series.length + data.data.values.length === 0 ? <Body size={12.5} tone="faint">No data.</Body> : undefined}
      {data.data && data.data.series.length > 0 ? (
        <Plot series={data.data.series} from={data.data.from} to={data.data.to} label={panel.title || 'Chart'}
          {...(panel.unit === undefined ? {} : { unit: panel.unit })} {...(panel.decimals === undefined ? {} : { decimals: panel.decimals })}
          {...(panel.min === undefined ? {} : { min: panel.min })} {...(panel.max === undefined ? {} : { max: panel.max })}
          rules={thresholds.flatMap((t) => (t.value === undefined ? [] : [{ value: t.value, color: paint(t.color) }]))} />
      ) : undefined}
      {data.data && data.data.values.length > 0 ? (panel.kind === 'table' ? (
        <View layout={{ gap: 9 }}>
          {data.data.values.slice(0, 100).map((v, i) => (
            <View key={i} layout={{ flexDirection: 'row', gap: 12 }}>
              <Body size={12.5} tone="dim" lines={2} layout={{ flex: 1, flexShrink: 1 }}>{v.name}</Body>
              <Figure color={paint(thresholdColor(v.value, thresholds))}>{figure(v.value)}</Figure>
            </View>
          ))}
        </View>
      ) : (
        <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 14 }}>
          {data.data.values.slice(0, 12).map((v, i, all) => (
            <View key={i} layout={{ width: all.length === 1 ? '100%' : '46%', gap: 5 }}>
              <Display size={all.length === 1 ? 30 : 21} color={paint(thresholdColor(v.value, thresholds))}>{figure(v.value)}</Display>
              {(panel.kind === 'gauge' || panel.kind === 'bargauge') && panel.max !== undefined && panel.max > (panel.min ?? 0) ? (
                <Meter percent={((v.value - (panel.min ?? 0)) / (panel.max - (panel.min ?? 0))) * 100} color={paint(thresholdColor(v.value, thresholds))} />
              ) : undefined}
              {all.length > 1 ? <Body size={11.5} tone="faint" lines={2}>{v.name}</Body> : undefined}
            </View>
          ))}
        </View>
      )) : undefined}
      {note ? <Body size={12.5} tone="faint">{note}</Body> : undefined}
      {panel.kind === 'unsupported' || (drawsData && targets.length === 0 && skipped.length > 0) ? openInGrafana : undefined}
      {linkError ? <Notice tone="red" message="Grafana could not be opened." /> : undefined}
    </Card>
  )
}
