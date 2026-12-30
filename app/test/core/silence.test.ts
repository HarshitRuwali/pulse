import { expect, test } from 'bun:test'
import { buildSilence, matchesSilence, silenceEndsAt, silenceFor, type Silence } from '../../src/core/silence'
import type { AlertInstance } from '../../src/core/types'

const alert: AlertInstance = {
  id: 'HostDownhost=host-c,severity=critical', name: 'HostDown', state: 'firing',
  labels: { alertname: 'HostDown', host: 'host-c', severity: 'critical' }, annotations: {},
}

test('silence matches on every label, never the name alone', () => {
  const now = Date.UTC(2026, 11, 23, 12, 0, 0)
  const body = buildSilence(alert, now + 3_600_000, now) as { matchers: { name: string; value: string }[] }
  expect(body.matchers).toEqual([
    { name: 'alertname', value: 'HostDown', isRegex: false },
    { name: 'host', value: 'host-c', isRegex: false },
    { name: 'severity', value: 'critical', isRegex: false },
  ])
  const silence: Silence = {
    id: 's1', matchers: body.matchers.map((m) => ({ ...m, isRegex: false })),
    startsAt: now, endsAt: now + 3_600_000, comment: 'from Pulse', createdBy: 'Pulse',
  }
  expect(matchesSilence(silence, alert)).toBe(true)
  expect(matchesSilence(silence, { ...alert, labels: { ...alert.labels, host: 'host-a' } })).toBe(false)
  expect(silenceFor(alert, [silence], now)).toBe(silence)
  expect(silenceFor(alert, [silence], now + 3_600_000)).toBeUndefined()
})

test('lengths end where they say, in the phone local time', () => {
  const now = new Date(2026, 11, 23, 21, 30, 0).getTime()
  expect(silenceEndsAt('hour', now)).toBe(now + 3_600_000)
  expect(silenceEndsAt('eightHours', now)).toBe(now + 8 * 3_600_000)
  expect(new Date(silenceEndsAt('endOfDay', now))).toMatchObject({ getHours: expect.anything() })
  expect(new Date(silenceEndsAt('endOfDay', now)).getHours()).toBe(23)
  expect(new Date(silenceEndsAt('untilEight', now)).getDate()).toBe(24)
  expect(new Date(silenceEndsAt('untilEight', now)).getHours()).toBe(8)
})
