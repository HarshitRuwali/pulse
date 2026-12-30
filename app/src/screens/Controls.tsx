import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { View } from 'nitro-ui-renderer'
import { isSameName, matchResource } from '../extensions/match'
import type { Extension, ExtensionSession, Resource, ResourceAction, Unlock } from '../extensions/types'
import { ActivityBoard, activityKey } from '../state/activity'
import type { Outcome } from '../state/follow'
import { format } from '../core/units'
import { extensionById, extensions } from '../extensions/registry'
import { kit, store } from '../state/device'
import { expireAnswers, useAppState, useLoad, type Loaded } from '../state/hooks'
import { rgba } from '../theme/themes'
import { HoldButton, Press, TextButton } from '../ui/press'
import { Card, Divider, Empty, Field, Icon, Loading, Notice, Page, Row, Section, type SymbolName } from '../ui/parts'
import { Body, Display, Figure } from '../ui/text'
import { useTheme } from '../ui/theme'
import { useNav } from './routes'

const board = new ActivityBoard()

/** Sends an action and writes down what came of it, also after its page is gone. */
async function performTask(key: string, extensionId: string, session: ExtensionSession, resource: Resource, title: string, send: () => Promise<import('../extensions/types').TaskHandle>): Promise<Outcome> {
  const entry = store.recordAction({
    via: extensionById(extensionId)?.name ?? extensionId,
    target: resource.host === undefined ? resource.name : `${resource.name} on ${resource.host}`,
    action: title,
  })
  try {
    const outcome = await board.start(key, title, send)
    store.finishAction(entry, outcome.kind, outcome.kind === 'succeeded' ? undefined : outcome.message)
    return outcome
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // An answer lost on the way back does not mean that nothing happened.
    store.finishAction(entry, /may have been started/.test(message) ? 'unknown' : 'refused', message)
    throw error
  } finally {
    // Whatever came of it, what Grafana said before no longer counts.
    expireAnswers()
  }
}

async function perform(key: string, extensionId: string, session: ExtensionSession, resource: Resource, action: ResourceAction): Promise<Outcome> {
  return performTask(key, extensionId, session, resource, action.title, () => session.run(resource, action.id))
}

/** A name that says when it was taken, in the phone's local time. */
export function snapshotName(now: number): string {
  const date = new Date(now)
  const two = (n: number) => String(n).padStart(2, '0')
  return `pulse-${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}`
}

function useActivity(key: string) {
  return useSyncExternalStore(board.subscribe, () => board.getState()[key])
}

const revisions = new WeakMap<object, number>()
let revision = 0
/** A new number each time its settings are saved, also when only the secret changed. */
export function useSaves(id: string): number | undefined {
  const values = useAppState((s) => s.extensions[id]?.values)
  if (!values) return undefined
  if (!revisions.has(values)) revisions.set(values, ++revision)
  return revisions.get(values)
}

/** The machines, with the session they came from: an action must go back to the same place. */
export function useResources(id: string) {
  // What another server or another token showed must not stay.
  const saves = useSaves(id)
  return useLoad(saves === undefined ? undefined : `resources:${id}:${saves}`, async (_api, signal) => {
    const session = store.session(id)
    if (!session) throw new Error('Its settings no longer work. Open Settings and connect it again.')
    return { session, list: await session.resources(signal) }
  })
}

export interface Control { extension: Extension; links: Record<string, string>; resources: Loaded<{ session: ExtensionSession; list: Resource[] }> }

const controlling = extensions.filter((e) => e.provides === 'controls')

/** Everything that is switched on and can act, read once for a whole screen. */
export function useControls(): Control[] {
  const enabled = useAppState((s) => s.extensions)
  // The extensions are fixed when the app is built, so these hooks always run in the same order.
  const loaded = controlling.map((extension) => ({ extension, resources: useResources(extension.id) }))
  return loaded.flatMap(({ extension, resources }) => {
    const links = enabled[extension.id]?.links
    return links ? [{ extension, links, resources }] : []
  })
}

/** This kind names the host it lives on, so there is nothing to match or choose. */
export const isHosted = ({ resources }: Control): boolean => resources.data?.list.some((r) => r.host !== undefined) ?? false

/** The one machine that a Grafana host is, if that is certain. */
export function machineOf(control: Control, host: string): Resource | undefined {
  return control.resources.data && !isHosted(control) ? matchResource(host, control.resources.data.list, control.links) : undefined
}

export function useStatusColor() {
  const { p } = useTheme()
  return (resource: Resource) => ({ running: p.green, stopped: p.red, paused: p.yellow, unknown: p.faint })[resource.status]
}

const ICONS: Record<string, SymbolName> = {
  start: 'play.fill', resume: 'playpause.fill', reboot: 'arrow.clockwise', restart: 'arrow.clockwise', shutdown: 'power', stop: 'bolt.fill',
}

/** A machine's status, its running action, and what can be done to it. The only way to an action page. */
export function ControlPanel({ extensionId, session, resource, isFresh, onFinished }: {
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
  const isLocked = resource.isViewOnly
  const actions = isFresh && !isBusy ? session.actions(resource) : []
  const unlock = () => { nav.push('Unlock', { extensionId, id: resource.id, name: resource.name }) }
  return (
    <Card padding={0}>
      <Row title={resource.name} dot={color(resource)} subtitle={resource.detail} value={resource.status} />
      {activity ? (
        <View>
          <Divider />
          <Row title={activity.title} value={isBusy ? 'in progress' : { succeeded: 'done', failed: 'failed', unknown: 'not sure' }[outcome ?? 'unknown']}
            valueColor={isBusy ? p.yellow : outcome === 'succeeded' ? p.green : p.red}
            {...(activity.outcome && activity.outcome.kind !== 'succeeded' ? { subtitle: activity.outcome.message } : {})} />
        </View>
      ) : undefined}
      {actions.length > 0 ? (
        <View layout={{ gap: 10, padding: 10, paddingTop: 2 }}>
          <View layout={{ flexDirection: 'row', gap: 8 }}>
            {actions.map((action) => {
              const tone = isLocked ? p.faint : action.risk === 'normal' ? p.green : action.risk === 'disruptive' ? p.orange : p.red
              return (
                <Press key={action.id} label={isLocked ? `${action.title}, locked` : action.title}
                  hint={isLocked ? 'Shows how to unlock it' : 'Nothing happens until you confirm'}
                  onPress={() => { if (isLocked) unlock(); else nav.push('Action', { extensionId, session, resource, action }) }}
                  layout={{ flex: 1, minHeight: 68, paddingVertical: 10, paddingHorizontal: 4, gap: 7, alignItems: 'center', justifyContent: 'center' }}
                  style={{ background: rgba(tone, 0.14), cornerRadius: 12 }}>
                  <Icon name={isLocked ? 'lock.fill' : ICONS[action.id] ?? 'bolt.fill'} size={18} color={tone} />
                  <Body size={12.5} weight="semibold" align="center" lines={2} tone={isLocked ? 'dim' : 'text'}>{action.title}</Body>
                </Press>
              )
            })}
          </View>
          {isLocked && session.unlock ? (
            <View layout={{ flexDirection: 'row', alignItems: 'center', paddingLeft: 4 }}>
              <Body size={12.5} tone="dim" layout={{ flex: 1, flexShrink: 1 }}>Locked. The token may look at this machine but not act on it.</Body>
              <TextButton title="Unlock" onPress={unlock} />
            </View>
          ) : resource.isProtected ? <Body size={12.5} tone="dim" layout={{ marginLeft: 4 }}>Protected: actions need its name typed.</Body> : undefined}
        </View>
      ) : undefined}
    </Card>
  )
}

/** What runs on this host because it is their server. Two hosts with the server's name mean nobody knows which. */
function carriedBy(control: Control, host: string, hosts: readonly string[]): Resource[] {
  if (Object.prototype.hasOwnProperty.call(control.links, host) || machineOf(control, host)) return []
  return (control.resources.data?.list ?? []).filter(({ node }) => node !== undefined && isSameName(node, host) && hosts.filter((h) => isSameName(node, h)).length === 1)
}

/** On a host's page: what can be done to the machine it is, first of all. */
export function HostControls({ control, host, hosts }: { control: Control; host: string; hosts: readonly string[] }) {
  const nav = useNav()
  const { extension, resources } = control
  const resource = machineOf(control, host)
  const list = resources.data?.list ?? []
  const onIt = isHosted(control) ? list.filter((r) => r.host === host) : carriedBy(control, host, hosts)
  if (resources.data && !resource && onIt.length === 0) return resources.error ? <Notice message={resources.error.message} onRetry={resources.reload} /> : undefined
  return (
    <Section title={extension.name} detail={resource?.detail ?? (onIt.length > 0 ? String(onIt.length) : '')}>
      {resources.error ? <Notice message={resources.error.message} onRetry={resources.reload} /> : undefined}
      {!resources.data && !resources.error ? <Loading what="controls" /> : undefined}
      {resource && resources.data ? (
        <ControlPanel extensionId={extension.id} session={resources.data.session} resource={resource} isFresh={!resources.error} onFinished={resources.reload} />
      ) : undefined}
      {resource && resources.data?.session.inspect ? (
        <Card padding={0}>
          <Row title="Hardware, disks and snapshots" onPress={() => { nav.push('Resource', { extensionId: extension.id, id: resource.id, name: resource.name }) }} />
        </Card>
      ) : undefined}
      {onIt.length > 0 ? <ResourceList extensionId={extension.id} list={onIt} /> : undefined}
    </Section>
  )
}

/** On a host's page, last: corrects which machine it is. */
export function HostLink({ control, host, hosts }: { control: Control; host: string; hosts: readonly string[] }) {
  const nav = useNav()
  const { extension, resources, links } = control
  if (!resources.data || isHosted(control)) return undefined
  const resource = machineOf(control, host)
  return (
    <Card padding={0}>
      <Row title={resource ? 'Wrong machine?' : 'Choose machine'}
        subtitle={resource ? `Linked to ${resource.name}, ${resource.detail}` : links[host] === '' ? `Not linked to ${extension.name}`
          : carriedBy(control, host, hosts).length > 0 ? `This looks like a ${extension.name} server. If not, choose what it is.` : `No single ${extension.name} machine is called ${host}`}
        onPress={() => { nav.push('Link', { extensionId: extension.id, host }) }} />
    </Card>
  )
}

/** Machines as rows. Each opens its own page, with its buttons on top. */
export function ResourceList({ extensionId, list }: { extensionId: string; list: Resource[] }) {
  const nav = useNav()
  const color = useStatusColor()
  return (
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
  )
}

/** Why the buttons are locked, and exactly what opens them. Watches for the change. */
export function UnlockPage({ route }: { route: { params: { extensionId: string; id?: string; name?: string } } }) {
  const nav = useNav()
  const { extensionId, id, name } = route.params
  const resources = useResources(extensionId)
  const list = resources.data?.list ?? []
  const resource = id === undefined ? undefined : list.find((r) => r.id === id && r.name === name)
  const isGone = id !== undefined && resources.data !== undefined && !resource
  const locked = list.filter((r) => r.isViewOnly).length
  const isOpen = id === undefined ? list.length > 0 && locked === 0 : resource !== undefined && !resource.isViewOnly
  const how = resources.data?.session.unlock?.(resource)
  const product = extensionById(extensionId)?.name ?? extensionId
  return (
    <Page title="unlock" onBack={() => { nav.goBack() }}>
      {resources.error ? <Notice message={resources.error.message} onRetry={resources.reload} /> : undefined}
      {!resources.data && !resources.error ? <Loading what="permissions" /> : undefined}
      {isGone ? <Empty title="it is gone" message="This machine was removed, renamed or moved. Go back and open it again from the list." /> : isOpen ? (
        <Card gap={8}>
          <Display size={20} tone="green">unlocked.</Display>
          <Body tone="dim">{name === undefined ? 'Open Fleet and tap a machine. Its buttons are at the top.' : `You can act on ${name} now.`}</Body>
          <TextButton title={name === undefined ? 'Back' : 'Back to the machine'} onPress={() => { nav.goBack() }} />
        </Card>
      ) : how ? (
        <View layout={{ gap: 18 }}>
          <Card gap={8}>
            <Body>{`${product} decides what this phone may do. ${resource ? `Its token may look at ${resource.name}, but not start, reboot or stop it.` : `Its token may only look at ${locked === list.length ? 'your machines' : `${locked} of your ${list.length} machines`}, not start, reboot or stop them.`}`}</Body>
            <Body tone="dim" size={13}>{`${how.where} This page notices by itself when it worked.`}</Body>
          </Card>
          {how.commands.map((c) => <Command key={c.title} {...c} />)}
          <Body size={12.5} tone="faint" layout={{ marginLeft: 4 }}>{how.note}</Body>
        </View>
      ) : undefined}
    </Page>
  )
}

function Command({ title, text, also }: Unlock['commands'][number]) {
  return (
    <Section title={title}>
      <Card gap={4}>
        <Copyable text={text} title="Copy commands" />
        {also ? (
          <View layout={{ gap: 6, paddingTop: 6 }}>
            <Body size={12.5} tone="orange">{also.when}</Body>
            <Copyable text={also.text} title="Copy this one" />
          </View>
        ) : undefined}
      </Card>
    </Section>
  )
}

function Copyable({ text, title }: { text: string; title: string }) {
  const [isCopied, setCopied] = useState(false)
  return (
    <View layout={{ gap: 4 }}>
      {/* The font joins two dashes into one sign that hides the space before it, so they are kept apart on screen. */}
      <Figure size={11.5} lines={0}>{text.replaceAll('--', '-\u200c-')}</Figure>
      <TextButton title={isCopied ? 'Copied' : title} onPress={() => { kit.copy(text); kit.announce('Copied'); setCopied(true) }} />
    </View>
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
  // A snapshot first only makes sense before a machine is taken off, not before it is started.
  const offersSnapshot = session.snapshot !== undefined && ['reboot', 'shutdown', 'stop'].includes(action.id)
  const [snapshotFirst, setSnapshotFirst] = useState(true)
  const snapshotLocked = resource.canSnapshot === false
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
    if (isBusy.current || !isNamed || !isHere.current || resource.isViewOnly) return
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
      if (offersSnapshot && snapshotFirst && !snapshotLocked && session.snapshot) {
        const taken = await performTask(key, extensionId, session, resource, 'Snapshot', () => session.snapshot!(resource, snapshotName(Date.now())))
        // Leaving during the snapshot does not cancel the action, as with the action itself.
        if (taken.kind !== 'succeeded') {
          kit.haptic('error')
          setStage({ kind: 'done', outcome: taken })
          return
        }
      }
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
    : activity?.stage === 'following' ? `${activity.title}: in progress...` : 'sending...'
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
          {offersSnapshot ? (
            <Row title="Take a snapshot first" subtitle={snapshotLocked ? 'Locked: the token cannot take snapshots.' : `As ${snapshotName(Date.now())}, before anything stops.`}
              isSelected={snapshotFirst && !snapshotLocked} onPress={() => { if (!snapshotLocked) setSnapshotFirst((on) => !on) }} />
          ) : undefined}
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
