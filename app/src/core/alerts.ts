import { sortByName } from './compare'
import type { AlertInstance, AlertState } from './types'

/** Counted on the Alerts tab badge: firing, or the rule cannot evaluate. */
export function needsAttention(state: AlertState): boolean {
  return state === 'firing' || state === 'error' || state === 'nodata'
}

export interface AlertGroups {
  firing: AlertInstance[]
  /** Rules that cannot evaluate: as worth a look as a firing alert. */
  broken: AlertInstance[]
  pending: AlertInstance[]
  other: AlertInstance[]
}

export function groupAlerts(alerts: readonly AlertInstance[]): AlertGroups {
  const pick = (test: (state: AlertState) => boolean) => sortByName(alerts.filter((a) => test(a.state)))
  return {
    firing: pick((s) => s === 'firing'),
    broken: pick((s) => needsAttention(s) && s !== 'firing'),
    pending: pick((s) => s === 'pending'),
    other: pick((s) => s === 'normal'),
  }
}
