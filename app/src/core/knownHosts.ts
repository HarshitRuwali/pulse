// Hosts this device has seen on a server. A host that stops reporting drops
// out of Prometheus' lookback window after a few hours; remembering its name
// keeps it on the Fleet screen as Down until the user forgets it.

import { sortByName } from './compare'
import type { ConnectionSettings, HostSummary } from './types'

/** `fetched` plus a Down entry for every remembered name it is missing, by name. */
export function merge(fetched: readonly HostSummary[], remembered: Iterable<string>): HostSummary[] {
  const present = new Set(fetched.map((h) => h.name))
  const missing = [...new Set(remembered)]
    .filter((name) => !present.has(name))
    .map((name): HostSummary => ({ name, isUp: false, extraLabels: {}, isRemembered: true }))
  return sortByName([...fetched, ...missing])
}

/** Remembered names are kept per server and host label. */
export function scope(settings: ConnectionSettings): string {
  return `${settings.baseURL}|${settings.hostLabel}`
}
