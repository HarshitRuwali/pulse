import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { View } from 'nitro-ui-renderer'
import { matchResource } from '../extensions/match'
import type { Extension, ExtensionSession, Resource, ResourceAction } from '../extensions/types'
import { ActivityBoard, activityKey } from '../state/activity'
import type { Outcome } from '../state/follow'
import { extensionById } from '../extensions/registry'
import { kit, store } from '../state/device'
import { useAppState, useLoad } from '../state/hooks'
import { HoldButton, TextButton } from '../ui/press'
import { Card, Divider, Field, Loading, Notice, Page, Row, Section } from '../ui/parts'
import { Body, Display, Figure } from '../ui/text'
import { useTheme } from '../ui/theme'
import { useNav } from './routes'

const board = new ActivityBoard()

/** Sends an action and writes down what came of it, also after its page is gone. */
async function perform(key: string, extensionId: string, session: ExtensionSession, resource: Resource, action: ResourceAction): Promise<Outcome> {
  const entry = store.recordAction({
    via: extensionById(extensionId)?.name ?? extensionId,
    target: resource.host === undefined ? resource.name : `${resource.name} on ${resource.host}`,
    action: action.title,
  })
  try {
    const outcome = await board.start(key, action.title, () => session.run(resource, action.id))
    store.finishAction(entry, outcome.kind, outcome.kind === 'succeeded' ? undefined : outcome.message)
    return outcome
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // An answer lost on the way back does not mean that nothing happened.
    store.finishAction(entry, /may have been started/.test(message) ? 'unknown' : 'refused', message)
    throw error
  }
}

function useActivity(key: string) {
  return useSyncExternalStore(board.subscribe, () => board.getState()[key])
}

/** The machines, with the session they came from: an action must go back to the same place. */
export function useResources(id: string) {
  // Keyed by address too: after a change of server the old guests must not show.
  const isOn = useAppState((s) => s.extensions[id] !== undefined)
  const address = useAppState((s) => s.extensions[id]?.values['baseURL'])
  return useLoad(isOn ? `resources:${id}:${address ?? ''}` : undefined, async (_api, signal) => {
    const session = store.session(id)
    if (!session) throw new Error('Its settings no longer work. Open Settings and connect it again.')
    return { session, list: await session.resources(signal) }
  })
}

export function useStatusColor() {
  const { p } = useTheme()
  return (resource: Resource) => ({ running: p.green, stopped: p.red, paused: p.yellow, unknown: p.faint })[resource.status]
}

/** A machine's status, its running action, and what can be done to it. The only way to an action page. */
export function ResourceRows({ extensionId, session, resource, isFresh, onFinished }: {
  extensionId: string; session: ExtensionSession; resource: Resource
  /** False when the last reading failed: acting on an old one could stop what was just started. */
  isFresh: boolean
  onFinished: () => void
}) {
  const nav = useNav()
  const { p } = useTheme()
  const color = useStatusColor()
  const address = useAppState((s) => s.extensions[extensionId]?.values['baseURL'])
  const activity = useActivity(activityKey(extensionId, address, resource.id))
  const isBusy = activity !== undefined && activity.stage !== 'done'
  const outcome = activity?.outcome?.kind
  // Its status is only right again once the action has ended.
  useEffect(() => { if (outcome) onFinished() }, [outcome])
  const note = resource.isViewOnly ? 'View only: this token may not change it' : resource.isProtected ? 'Protected: actions need its name typed' : undefined
  return (
    <View>
      <Row title={resource.name} dot={color(resource)} value={resource.status} {...(note ? { subtitle: note } : {})} />
      {activity ? (
        <View>
          <Divider />
          <Row title={activity.title} value={isBusy ? 'in progress' : { succeeded: 'done', failed: 'failed', unknown: 'not sure' }[outcome ?? 'unknown']}
            valueColor={isBusy ? p.yellow : outcome === 'succeeded' ? p.green : p.red}
            {...(activity.outcome && activity.outcome.kind !== 'succeeded' ? { subtitle: activity.outcome.message } : {})} />
        </View>
      ) : undefined}
      {isFresh && !isBusy ? session.actions(resource).map((action) => (
        <View key={action.id}>
          <Divider />
          <Row title={action.title} valueColor={p.faint}
            {...(action.risk === 'normal' ? {} : { value: action.risk === 'destructive' ? 'can lose data' : 'interrupts it' })}
            onPress={() => { nav.push('Action', { extensionId, session, resource, action }) }} />
        </View>
      )) : undefined}
    </View>
  )
}

/** The part of a host's page where an extension can act on it. */
export function HostControls({ extension, host }: { extension: Extension; host: string }) {
  const nav = useNav()
  const links = useAppState((s) => s.extensions[extension.id]?.links)
  const resources = useResources(extension.id)
  const resource = resources.data && links ? matchResource(host, resources.data.list, links) : undefined
  const color = useStatusColor()
  const hosted = resources.data?.list.filter((r) => r.host === host) ?? []
  // This kind lives on hosts by its own account, so there is nothing to match or choose.
  if (resources.data?.list.some((r) => r.host !== undefined)) {
    if (hosted.length === 0) return undefined
    return (
      <Section title={extension.name} detail={String(hosted.length)}>
        {resources.error ? <Notice message={resources.error.message} onRetry={resources.reload} /> : undefined}
        <Card padding={0}>
          {hosted.map((r, i) => (
            <View key={r.id}>
              {i > 0 ? <Divider /> : undefined}
              <Row title={r.name} dot={color(r)} subtitle={[r.detail, r.isProtected ? 'protected' : undefined].filter(Boolean).join(' · ')}
                onPress={() => { nav.push('Resource', { extensionId: extension.id, id: r.id, name: r.name }) }} />
            </View>
          ))}
        </Card>
      </Section>
    )
  }
  return (
    <Section title={extension.name} {...(resource ? { detail: resource.detail } : {})}>
      {resources.error ? <Notice message={resources.error.message} onRetry={resources.reload} /> : undefined}
      {!resources.data && !resources.error ? <Loading what="controls" /> : undefined}
      {resources.data ? (
        <Card padding={0}>
          {resource ? (
            <ResourceRows extensionId={extension.id} session={resources.data.session} resource={resource}
              isFresh={!resources.error} onFinished={resources.reload} />
          ) : (
            <Row title={links?.[host] === '' ? 'Not linked' : 'No match'} subtitle={`No single ${extension.name} machine is called ${host}. Choose one yourself.`} />
          )}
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
  const shown = (resources.data?.list ?? []).filter((r) => `${r.name} ${r.detail}`.toLowerCase().includes(wanted))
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

type Stage = { kind: 'ready' } | { kind: 'checking' } | { kind: 'sent' } | { kind: 'done'; outcome: Outcome }

interface ActionParams { extensionId: string; session: ExtensionSession; resource: Resource; action: ResourceAction }

/** The last stop before something happens. Name, consequence, hold, Face ID, then the real result. */
export function ActionPage({ route }: { route: { params: ActionParams } }) {
  const nav = useNav()
  const { p } = useTheme()
  const { extensionId, session, resource, action } = route.params
  const address = useAppState((s) => s.extensions[extensionId]?.values['baseURL'])
  const key = activityKey(extensionId, address, resource.id)
  const activity = useActivity(key)
  const [stage, setStage] = useState<Stage>({ kind: 'ready' })
  const [problem, setProblem] = useState<string>()
  const [typed, setTyped] = useState('')
  const isBusy = useRef(false)
  const isHere = useRef(true)
  useEffect(() => { isHere.current = true; return () => { isHere.current = false } }, [])

  const isNamed = !resource.isProtected || typed.trim() === resource.name
  const tone = action.risk === 'normal' ? 'green' : action.risk === 'disruptive' ? 'orange' : 'red'
  const backToReady = (message?: string) => {
    // The name field comes back empty, so what was typed must not still count.
    setTyped('')
    setStage({ kind: 'ready' })
    setProblem(message)
  }

  const go = async () => {
    if (isBusy.current || !isNamed || !isHere.current) return
    isBusy.current = true
    setProblem(undefined)
    setStage({ kind: 'checking' })
    try {
      const auth = await kit.authenticate(`${action.title} ${resource.name}`)
      // Leaving the page is a "no", even with Face ID still on screen.
      if (!isHere.current) return
      if (auth !== 'ok') {
        backToReady(auth === 'failed' ? 'That was not recognised. Nothing was sent.'
          : auth === 'unavailable' ? 'Set a passcode on this phone first. Nothing was sent.' : undefined)
        return
      }
      // The same id can exist on another server, such as a restored copy of this one.
      if (store.session(extensionId) !== session) {
        throw new Error('The connection was changed since this page opened. Nothing was sent. Go back and open the machine again.')
      }
      setStage({ kind: 'sent' })
      const outcome = await perform(key, extensionId, session, resource, action)
      if (!isHere.current) return
      kit.haptic(outcome.kind === 'succeeded' ? 'success' : 'error')
      kit.announce(outcome.kind === 'succeeded' ? `${action.title} finished` : outcome.message)
      setStage({ kind: 'done', outcome })
    } catch (error) {
      if (!isHere.current) return
      kit.haptic('error')
      backToReady(error instanceof Error ? error.message : String(error))
    } finally {
      isBusy.current = false
    }
  }

  const progress = stage.kind === 'checking' ? 'waiting for face id...'
    : activity?.stage === 'following' ? `${action.title}: in progress...` : 'sending...'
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
      ) : <Card><Display size={15} tone="dim">{progress}</Display></Card>}
      {problem ? <Notice tone="red" message={problem} /> : undefined}
    </Page>
  )
}
