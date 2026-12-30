// Questions several screens ask. They share one answer, and it is kept for when
// the server cannot be reached.

import { clock } from '../core/clock'
import { store } from './device'
import { useLoad, type Loaded } from './hooks'

export const useHosts = () =>
  useLoad('hosts', async (api, signal) => ({ fetched: await api.hosts(signal), source: store.getState().settings }), { isKept: true, isShared: true })
export const useAlerts = () => useLoad('alerts', (api, signal) => api.alerts(signal), { isKept: true, isShared: true })

/** True while what is on screen is from an earlier launch. */
export const isStale = (loaded: Loaded<unknown>): boolean => loaded.isSaved === true

/** Says how old what is on screen is, once that matters. */
export function ageNote(loaded: Loaded<unknown>): string {
  if (loaded.loadedAt === undefined || (!loaded.error && !loaded.isSaved)) return ''
  return ` Showing ${clock(loaded.loadedAt, Date.now() - loaded.loadedAt)}.`
}
