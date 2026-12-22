import { useEffect, useRef, useState } from 'react'
import { View } from 'nitro-ui-renderer'
import { matchResource } from '../extensions/match'
import type { Extension, Resource, ResourceAction } from '../extensions/types'
import { follow, type Outcome } from '../state/follow'
import { extensionById } from '../extensions/registry'
import { kit, store } from '../state/device'
import { useAppState, useLoad } from '../state/hooks'
import { HoldButton, TextButton } from '../ui/press'
import { Card, Divider, Field, Loading, Notice, Page, Row, Section } from '../ui/parts'
import { Body, Display, Figure } from '../ui/text'
import { useTheme } from '../ui/theme'
import { useNav } from './routes'

export function useResources(id: string) {
  // Keyed by address too: after a change of server the old guests must not show.
  const address = useAppState((s) => s.extensions[id]?.values['baseURL'])
  return useLoad(address === undefined ? undefined : `resources:${id}:${address}`, async (_api, signal) => {
    const session = store.session(id)
    if (!session) throw new Error('Its settings no longer work. Open Settings and connect it again.')
    return session.resources(signal)
  })
}

/** The part of a host's page where an extension can act on it. */
export function HostControls({ extension, host }: { extension: Extension; host: string }) {
  const nav = useNav()
  const { p } = useTheme()
  const links = useAppState((s) => s.extensions[extension.id]?.links)
  const resources = useResources(extension.id)
  const resource = resources.data && links ? matchResource(host, resources.data, links) : undefined
  const session = store.session(extension.id)
  const color = resource ? { running: p.green, stopped: p.red, paused: p.yellow, unknown: p.faint }[resource.status] : p.faint
  const actions = resource && session ? session.actions(resource) : []
  // Acting on an old reading could stop something that was just started.
  const isFresh = !resources.error
  return (
    <Section title={extension.name} {...(resource ? { detail: resource.detail } : {})}>
      {resources.error ? <Notice message={resources.error.message} onRetry={resources.reload} /> : undefined}
      {!resources.data && !resources.error ? <Loading what="controls" /> : undefined}
      {resources.data ? (
        <Card padding={0}>
          {resource ? (
            <Row title={resource.name} dot={color} value={resource.status}
              {...(resource.isProtected ? { subtitle: 'Protected: actions need its name typed' } : {})} />
          ) : (
            <Row title={links?.[host] === '' ? 'Not linked' : 'No match'} subtitle={`No single ${extension.name} machine is called ${host}. Choose one yourself.`} />
          )}
          {isFresh ? actions.map((action) => (
            <View key={action.id}>
              <Divider />
              <Row title={action.title} valueColor={p.faint}
                {...(action.risk === 'normal' ? {} : { value: action.risk === 'destructive' ? 'can lose data' : 'interrupts it' })}
                onPress={() => { if (resource) nav.push('Action', { extensionId: extension.id, resource, action }) }} />
            </View>
          )) : undefined}
          <Divider />
          <Row title={resource ? 'Wrong machine?' : 'Choose machine'} onPress={() => { nav.push('Link', { extensionId: extension.id, host }) }} />
        </Card>
      ) : undefined}
    </Section>
  )
}

/** Picks which machine a host is, when the names do not say. */
export function LinkPage({ route }: { route: { params: { extensionId: string; host: string } } }) {
  const nav = useNav()
  const { extensionId, host } = route.params
  const links = useAppState((s) => s.extensions[extensionId]?.links)
  const resources = useResources(extensionId)
  const [search, setSearch] = useState('')
  const chosen = links?.[host]
  const choose = (id: string | undefined) => { store.linkHost(extensionId, host, id); nav.goBack() }
  const wanted = search.trim().toLowerCase()
  const shown = (resources.data ?? []).filter((r) => `${r.name} ${r.detail}`.toLowerCase().includes(wanted))
  return (
    <Page title="choose machine" onBack={() => { nav.goBack() }}>
      <Body tone="dim">{`Which one is ${host}? Actions on its page go to the machine you choose.`}</Body>
      <Card padding={0}>
        <Row title="Match by name" isSelected={chosen === undefined} onPress={() => { choose(undefined) }} />
        <Divider />
        <Row title="None" subtitle="Hide the actions for this host" isSelected={chosen === ''} onPress={() => { choose('') }} />
      </Card>
      <Field label="Search machines" placeholder="Search machines" returnKey="search" onChange={setSearch} />
      {resources.error ? <Notice message={resources.error.message} onRetry={resources.reload} /> : undefined}
      {!resources.data && !resources.error ? <Loading what="machines" /> : undefined}
      {shown.length > 0 ? (
        <Card padding={0}>
          {shown.map((r, i) => (
            <View key={r.id}>
              {i > 0 ? <Divider /> : undefined}
              <Row title={r.name} subtitle={r.detail} value={r.status} isSelected={chosen === r.id} onPress={() => { choose(r.id) }} />
            </View>
          ))}
        </Card>
      ) : undefined}
    </Page>
  )
}

type Stage =
  | { kind: 'ready' }
  | { kind: 'checking' }
  | { kind: 'sending' }
  | { kind: 'following' }
  | { kind: 'done'; outcome: Outcome }

/** The last stop before something happens. Name, consequence, hold, Face ID, then the real result. */
export function ActionPage({ route }: { route: { params: { extensionId: string; resource: Resource; action: ResourceAction } } }) {
  const nav = useNav()
  const { p } = useTheme()
  const { extensionId, resource, action } = route.params
  const [stage, setStage] = useState<Stage>({ kind: 'ready' })
  const [problem, setProblem] = useState<string>()
  const [typed, setTyped] = useState('')
  const isBusy = useRef(false)
  const following = useRef<AbortController>(undefined)
  useEffect(() => () => { following.current?.abort() }, [])

  const isNamed = !resource.isProtected || typed.trim() === resource.name
  const tone = action.risk === 'normal' ? 'green' : action.risk === 'disruptive' ? 'orange' : 'red'

  const go = async () => {
    if (isBusy.current || !isNamed) return
    isBusy.current = true
    setProblem(undefined)
    setStage({ kind: 'checking' })
    try {
      const auth = await kit.authenticate(`${action.title} ${resource.name}`)
      if (auth !== 'ok') {
        setStage({ kind: 'ready' })
        if (auth === 'failed') setProblem('That was not recognised. Nothing was sent.')
        if (auth === 'unavailable') setProblem('Set a passcode on this phone first. Nothing was sent.')
        return
      }
      setStage({ kind: 'sending' })
      const session = store.session(extensionId)
      if (!session) throw new Error('Its settings no longer work. Nothing was sent.')
      const task = await session.run(resource, action.id)
      setStage({ kind: 'following' })
      following.current = new AbortController()
      const outcome = await follow(task, { signal: following.current.signal })
      kit.haptic(outcome.kind === 'succeeded' ? 'success' : 'error')
      kit.announce(outcome.kind === 'succeeded' ? `${action.title} finished` : outcome.message)
      setStage({ kind: 'done', outcome })
    } catch (error) {
      kit.haptic('error')
      setStage({ kind: 'ready' })
      setProblem(error instanceof Error ? error.message : String(error))
    } finally {
      isBusy.current = false
    }
  }

  const progress = { checking: 'waiting for face id...', sending: 'sending...', following: `${action.title}: in progress...` }
  return (
    <Page title={action.title} onBack={() => { nav.goBack() }}>
      <Card gap={10}>
        <Display size={26} lines={3}>{resource.name}</Display>
        <Figure tone="faint">{`${extensionById(extensionId)?.name ?? ''} · ${resource.detail}`}</Figure>
        <Body>{action.consequence}</Body>
      </Card>
      {resource.isProtected ? (
        <Notice tone="red" message="This machine is protected. If your phone reaches your network through it, you may lose the connection and be unable to undo this from here." />
      ) : undefined}
      {stage.kind === 'done' ? (
        <Card gap={8}>
          <Display size={20} color={stage.outcome.kind === 'succeeded' ? p.green : stage.outcome.kind === 'failed' ? p.red : p.orange}>
            {{ succeeded: 'done.', failed: 'it failed.', unknown: 'not sure.' }[stage.outcome.kind]}
          </Display>
          {stage.outcome.kind === 'succeeded' ? undefined : <Body tone="dim">{stage.outcome.message}</Body>}
          <TextButton title="Back to the machine" onPress={() => { nav.goBack() }} />
        </Card>
      ) : stage.kind === 'ready' ? (
        <View layout={{ gap: 14 }}>
          {resource.isProtected ? (
            <Field title={`Type ${resource.name} to unlock`} label={`Type ${resource.name} to unlock`} placeholder={resource.name} onChange={setTyped} />
          ) : undefined}
          <HoldButton title={`hold to ${action.title}`} tone={tone} isEnabled={isNamed} onConfirm={() => { void go() }} />
          <Body size={12.5} tone="faint" align="center">Then Face ID or your passcode. Letting go early does nothing.</Body>
        </View>
      ) : <Card><Display size={15} tone="dim">{progress[stage.kind]}</Display></Card>}
      {problem ? <Notice tone="red" message={problem} /> : undefined}
    </Page>
  )
}
