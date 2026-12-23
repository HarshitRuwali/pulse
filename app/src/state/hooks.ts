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
interface Entry { data: unknown; at: number; isSaved?: boolean }
// Lets a tab show its last answer at once when it is opened again. It is keyed by
// connection, so nothing from another server can come back.
const cache = new Map<string, Entry>()
let cacheConnection = 0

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
  /** Keep the last good answer on the phone and show it until a new one comes. */
  options: { isKept?: boolean } = {},
): Loaded<T> {
  const connection = useAppState((s) => s.connectionID)
  const seconds = useAppState((s) => s.refreshSeconds)
  // Two lines: joined with &&, the second hook is skipped when the first is false, and React stops the app.
  const isFocused = useFocused()
  const isForeground = useForeground()
  const isRunning = isFocused && isForeground
  if (cacheConnection !== connection) { cache.clear(); cacheConnection = connection }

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

  useEffect(() => {
    if (full === undefined || !isRunning) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const run = async () => {
      setState((s) => (s.key === full ? { ...s, isLoading: true } : { key: full, isLoading: true }))
      try {
        const data = await latest.current(store.api, controller.signal)
        if (controller.signal.aborted) return
        const at = Date.now()
        cache.set(full, { data, at })
        if (options.isKept && key !== undefined) store.saveSnapshot(key, data, at)
        setState({ key: full, isLoading: false })
      } catch (error) {
        if (controller.signal.aborted || isAbort(error)) return
        setState({ key: full, isLoading: false, error: error instanceof Error ? error : new Error(String(error)) })
      }
      timer = setTimeout(() => { void run() }, seconds * 1000)
    }
    void run()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [full, isRunning, seconds, turn])

  const reload = useCallback(() => { setTurn((n) => n + 1) }, [])
  const current = state.key === full
  return {
    ...(hit ? { data: hit.data, loadedAt: hit.at, isSaved: hit.isSaved === true } : {}),
    ...(current && state.error ? { error: state.error } : {}),
    isLoading: current ? state.isLoading : true,
    reload,
  }
}
