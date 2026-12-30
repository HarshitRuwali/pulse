// Silencing one alert instance through Grafana's Alertmanager proxy.
//
// A silence matches on every label the instance carries, never on the alert
// name alone: the same rule fires for many machines, and muting one must not
// mute them all. Grafana keeps silencing a firing alert as firing, so the
// badge says "silenced", not "resolved".

import type { AlertInstance, Silence, SilenceMatcher } from './types'

export type SilenceLength = 'hour' | 'eightHours' | 'untilEight' | 'endOfDay'

export const SILENCE_LENGTHS: { id: SilenceLength; title: string }[] = [
  { id: 'hour', title: '1 hour' },
  { id: 'eightHours', title: '8 hours' },
  { id: 'untilEight', title: 'Until 8 am tomorrow' },
  { id: 'endOfDay', title: 'Until end of day' },
]

/** The moment a length ends, in epoch milliseconds, from the phone's local time. */
export function silenceEndsAt(length: SilenceLength, now: number): number {
  if (length === 'hour') return now + 3_600_000
  if (length === 'eightHours') return now + 8 * 3_600_000
  const date = new Date(now)
  if (length === 'endOfDay') return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999).getTime()
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1, 8, 0, 0, 0).getTime()
}

/** The body Grafana's Alertmanager endpoint expects, for exactly this instance. */
export function buildSilence(alert: AlertInstance, endsAt: number, now: number, comment = 'from Pulse'): Record<string, unknown> {
  return {
    matchers: Object.keys(alert.labels).sort().filter((name) => alert.labels[name] !== '')
      .map((name) => ({ name, value: alert.labels[name] ?? '', isRegex: false })),
    startsAt: new Date(now).toISOString(),
    endsAt: new Date(endsAt).toISOString(),
    comment,
    createdBy: 'Pulse',
  }
}

/** True when every matcher is an exact match on one of the instance's labels. */
export function matchesSilence(silence: Silence, alert: AlertInstance): boolean {
  return silence.matchers.length > 0 && silence.matchers.every((m) =>
    !m.isRegex && alert.labels[m.name] === m.value)
}

/** The live silence covering this instance, if any. A silence that has ended does not count. */
export function silenceFor(alert: AlertInstance, silences: readonly Silence[], now: number): Silence | undefined {
  return silences.filter((s) => s.endsAt > now && matchesSilence(s, alert))
    .sort((a, b) => b.endsAt - a.endsAt)[0]
}
