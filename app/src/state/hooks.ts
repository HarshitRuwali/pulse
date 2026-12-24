import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useNavigation } from 'nitro-ui-navigation'
import { Application } from 'nitro-ui-renderer'
import { isAbort } from '../core/http'
import type { GrafanaAPI } from '../core/types'
import { store } from './device'
import type { AppState } from './store'

/** `pick` must return a stored value, not build a new one. */
export function useAppState<T>(pick: (state: AppState) => T): T {
  return useSyncExternalStore(store.subscribe, () => pick(store.getState()))
}

export interface Loaded<T> {
  data?: T
  /** Set when the last load failed. `data` is then the last good answer. */
  error?: Error
  loadedAt?: number
  /** From an earlier launch, because the server has not answered yet. */
  isSaved?: boolean
  isLoading: boolean
  reload: () => void
}
interface Entry { data: unknown; at: number; isSaved?: boolean; serial?: number }
// Lets a tab show its last answer at once when it is opened again. It is keyed by
// connection, so nothing from another server can come back.
const cache = new Map<string, Entry>()
let cacheConnection = 0

/** One question on its way, and how many screens wait for its answer. */
interface Request { answer: Promise<unknown>; controller: AbortController; users: number; serial: number; since: number }
const underway = new Map<string, Request>()
/** When a shared answer arrived. Gone as soon as asking again failed. */
const fresh = new Map<string, number>()
const FRESH_MS = 30_000
/** Older than this, a request may hang on a network that is gone. A new screen then asks for itself. */
const JOIN_MS = 3000
let serial = 0

function forgetAnswers(): void {
  fresh.clear()
  // Those on their way still reach who asked, but nobody else.
  underway.clear()
}
let epoch = 0
const expiryListeners = new Set<() => void>()
const onExpiry = (listener: () => void) => {
  expiryListeners.add(listener)
  return () => { expiryListeners.delete(listener) }
}
/** After an action, or news from elsewhere: what was read before is read again, at once by the screen in front. */
export function expireAnswers(): void {
  forgetAnswers()
  epoch++
  for (const listener of [...expiryListeners]) listener()
}

/** Asks once for everyone who wants the same at the same time. It is cancelled when the last of them leaves. */
function join(key: string, ask: (signal: AbortSignal) => Promise<unknown>): { request: Request; leave: () => void } {
  const open = underway.get(key)
  const known = open && Math.abs(Date.now() - open.since) < JOIN_MS ? open : undefined
  const controller = known?.controller ?? new AbortController()
  const request = known ?? { controller, users: 0, serial: ++serial, since: Date.now(), answer: ask(controller.signal) }
  const isLatest = () => underway.get(key) === request
  const forget = () => { if (isLatest()) underway.delete(key) }
  if (!known) {
    underway.set(key, request)
    request.answer.then(() => { if (isLatest()) fresh.set(key, Date.now()) }, () => { if (isLatest()) fresh.delete(key) }).finally(forget)
  }
  request.users++
  const leave = () => {
    request.users--
    // The next screen may want the same, and it joins right after the last one has left.
    queueMicrotask(() => { if (request.users === 0) { controller.abort(); forget() } })
  }
  return { request, leave }
}

function useFocused(): boolean {
  const navigation = useNavigation()
  const [focused, setFocused] = useState(true)
  useEffect(() => {
    const stops = [
      navigation.addListener('focus', () => { setFocused(true) }),
      navigation.addListener('blur', () => { setFocused(false) }),
    ]
    return () => { for (const stop of stops) stop() }
  }, [navigation])
  return focused
}
export function useForeground(): boolean {
  const [active, setActive] = useState(() => Application.state !== 'background')
  useEffect(() => {
    const subscription = Application.addOnStateChangedListener((state) => { setActive(state !== 'background') })
    return () => { subscription.remove() }
  }, [])
  return active
}

/**
 * Loads now, then again on the refresh interval while its screen is in front.
 * An answer that arrives after a newer load has started is dropped.
 */
export function useLoad<T>(
  key: string | undefined,
  load: (api: GrafanaAPI, signal: AbortSignal) => Promise<T>,
  options: {
    /** Keep the last good answer on the phone and show it until a new one comes. */
    isKept?: boolean
    /**
     * Several screens ask this. They share one request, and going from one to the other does not
     * ask again within the refresh interval. Never for what an action is based on.
     */
    isShared?: boolean
  } = {},
): Loaded<T> {
  const connection = useAppState((s) => s.connectionID)
  const seconds = useAppState((s) => s.refreshSeconds)
  // Two lines: joined with &&, the second hook is skipped when the first is false, and React stops the app.
  const isFocused = useFocused()
  const isForeground = useForeground()
  const isRunning = isFocused && isForeground
  const expiries = useSyncExternalStore(onExpiry, () => (options.isShared ? epoch : 0))
  if (cacheConnection !== connection) { cache.clear(); forgetAnswers(); cacheConnection = connection }

  const full = key === undefined ? undefined : `${connection}:${key}`
  if (options.isKept && key !== undefined && full !== undefined && !cache.has(full)) {
    const saved = store.readSnapshot(key)
    if (saved) cache.set(full, { ...saved, isSaved: true })
  }
  const hit = full === undefined ? undefined : (cache.get(full) as { data: T; at: number; isSaved?: boolean } | undefined)
  const [state, setState] = useState<{ key?: string; error?: Error; isLoading: boolean }>({ isLoading: true })
  const [turn, setTurn] = useState(0)
  const latest = useRef(load)
  latest.current = load
  const lastTurn = useRef(turn)

  useEffect(() => {
    if (full === undefined || !isRunning) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let leave: (() => void) | undefined
    const ask = async (signal: AbortSignal) => latest.current(store.api, signal)
    const run = async () => {
      setState((s) => (s.key === full ? { ...s, isLoading: true } : { key: full, isLoading: true }))
      try {
        let request: Request | undefined
        if (options.isShared) ({ request, leave } = join(full, ask))
        const data = await (request?.answer ?? ask(controller.signal))
        leave = undefined
        if (controller.signal.aborted) return
        // Another screen may have put the same answer there already, or one that was asked for later.
        if (!request || (cache.get(full)?.serial ?? 0) < request.serial) {
          const at = Date.now()
          cache.set(full, { data, at, ...(request ? { serial: request.serial } : {}) })
          if (options.isKept && key !== undefined) store.saveSnapshot(key, data, at)
        }
        setState({ key: full, isLoading: false })
      } catch (error) {
        leave = undefined
        if (controller.signal.aborted || isAbort(error)) return
        setState({ key: full, isLoading: false, error: error instanceof Error ? error : new Error(String(error)) })
      }
      timer = setTimeout(() => { void run() }, seconds * 1000)
    }
    // Asked for by hand: never an answer, or a request, from before.
    if (turn !== lastTurn.current) { underway.delete(full); fresh.delete(full) }
    lastTurn.current = turn
    const age = Date.now() - (fresh.get(full) ?? 0)
    if (options.isShared && cache.has(full) && age >= 0 && age < Math.min(seconds * 1000, FRESH_MS)) {
      setState({ key: full, isLoading: false })
      timer = setTimeout(() => { void run() }, seconds * 1000 - age)
    } else void run()
    return () => { controller.abort(); leave?.(); clearTimeout(timer) }
  }, [full, isRunning, seconds, turn, expiries])

  const reload = useCallback(() => { setTurn((n) => n + 1) }, [])
  const current = state.key === full
  return {
    ...(hit ? { data: hit.data, loadedAt: hit.at, isSaved: hit.isSaved === true } : {}),
    ...(current && state.error ? { error: state.error } : {}),
    isLoading: current ? state.isLoading : true,
    reload,
  }
}
