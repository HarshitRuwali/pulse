// Named services on machines that run pulse-helper (docs/SERVICE-HELPER.md).
// Nothing an answer says is used before its signature is verified, a restart is
// sent once and never retried, and a key never appears in an error or a URL.

import { AbortError, isAbort, type HttpResponse, type Transport } from '../../core/http'
import type { Crypto, Extension, ExtensionSession, ListEntry, Resource, ResourceAction, TaskState } from '../types'

interface Machine { name: string; address: string; key: string }
type ServiceState = 'running' | 'stopped' | 'failed' | 'changing' | 'missing' | 'unknown'
interface Service { id: string; name: string; kind: 'systemd' | 'docker'; state: ServiceState; critical: boolean }
type Method = 'GET' | 'POST'

const KEY = /^[0-9a-f]{64}$/
const JOB = /^[0-9a-f]{32}$/
/** A refusal with one of these statuses means the helper started nothing. */
const REFUSED = [400, 401, 403, 404, 409, 429]
const MAY_HAVE_STARTED = 'The restart may have been started. Check the service before trying again.'
const KEY_MISMATCH = 'The key does not match. Pair this machine again.'

/** `message` is for the user; `short` is for the machine's row in the list. */
class HelperError extends Error {
  constructor(message: string, readonly short: string, readonly status?: number, readonly code?: string) {
    super(message)
  }
}

// Pairing lines. An error never quotes what was pasted: with the parts in the
// wrong order, any of them can be the key.

function isIPv4(host: string): boolean {
  const parts = host.split('.')
  return parts.length === 4 && parts.every((p) => /^(0|[1-9][0-9]{0,2})$/.test(p) && Number(p) <= 255)
}

function isIPv6(host: string): boolean {
  const halves = host.split('::')
  if (halves.length > 2) return false
  const groups = halves.flatMap((half) => (half === '' ? [] : half.split(':')))
  const last = groups[groups.length - 1]
  let size = groups.length
  if (last !== undefined && last.includes('.')) {
    if (!host.endsWith(last) || !isIPv4(last)) return false
    groups.pop()
    size++
  }
  if (!groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return false
  return halves.length === 2 ? size < 8 : size === 8
}

// Parsed by hand: the URL class in React Native runtimes is incomplete.
function parseAddress(raw: string, where: string): string {
  const match = /^(https?):\/\/(\[[0-9a-f:.]+\]|[a-z0-9_.-]+):([0-9]{1,5})$/i.exec(raw)
  const scheme = match?.[1]?.toLowerCase()
  const host = match?.[2]?.toLowerCase() ?? ''
  const port = Number(match?.[3])
  const isBracketed = host.startsWith('[')
  const isValidHost = isBracketed
    ? isIPv6(host.slice(1, -1))
    // Digits and dots only must be a real IPv4 address.
    : /^[0-9.]+$/.test(host) && host.includes('.') ? isIPv4(host) : host.split('.').every((label) => label !== '')
  if (!match || !isValidHost || port < 1 || port > 65535) {
    throw new Error(`${where}: the address must be http://host:port or https://host:port, with nothing else in it. An IPv6 address goes in brackets.`)
  }
  if (scheme === 'http' && !isBracketed && !isIPv4(host) && host.includes('.') && !host.endsWith('.local')) {
    throw new Error(`${where}: iOS blocks plain http to this kind of name. With http, use an IP address, a name without dots or a name ending in .local, or else use https.`)
  }
  return `${scheme}://${host}:${port}`
}

function parseLine(line: string, where: string): Machine {
  const parts = line.split('|')
  if (parts[0] !== 'pulse1') {
    throw new Error(`${where}: a pairing line starts with "pulse1|". Paste the whole line that "pulse-helper pair" prints.`)
  }
  if (parts.length !== 4) {
    throw new Error(`${where}: a pairing line has four parts with "|" between them, and only one line goes on each line.`)
  }
  const [, name = '', address = '', key = ''] = parts
  // A long run of hex in the name is most likely the key in the wrong place.
  if (name === '' || name.length > 100 || /[\s\u0000-\u001f\u007f]/.test(name) || /[0-9a-f]{32}/i.test(name)) {
    throw new Error(`${where}: the machine name is missing, too long, has spaces or looks like a key.`)
  }
  const parsed = parseAddress(address, `${where} (${name})`)
  if (!KEY.test(key)) {
    throw new Error(`${where} (${name}): the key must be 64 characters, 0 to 9 and a to f. Copy the whole line again.`)
  }
  return { name, address: parsed, key }
}

const lineOf = (m: Machine) => `pulse1|${m.name}|${m.address}|${m.key}`
const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
// A one-line field turns pasted line breaks into spaces.
const linesOf = (value: string) => value.split(/[\r\n]+|\s+(?=pulse1\|)/).map((l) => l.trim()).filter((l) => l !== '')

function parseEntered(value: string): Machine[] {
  const found: Machine[] = []
  linesOf(value).forEach((line, i) => {
    const machine = parseLine(line, `Line ${i + 1}`)
    const twin = found.find((m) => sameName(m.name, machine.name))
    if (!twin) found.push(machine)
    else if (lineOf(twin) !== lineOf(machine)) {
      throw new Error(`Line ${i + 1}: there are two different lines for ${machine.name}. Keep the newer one.`)
    }
  })
  return found
}

/** What is already saved. A line that cannot be read is left out, so it can be replaced. */
function parseSaved(saved: string): Machine[] {
  return linesOf(saved).flatMap((line) => {
    try {
      return [parseLine(line, 'Saved line')]
    } catch {
      return []
    }
  })
}

function addToList(saved: string, entered: string): string {
  const added = parseEntered(entered)
  if (added.length === 0) throw new Error('Paste the line that "pulse-helper pair" prints.')
  const list = parseSaved(saved)
  for (const machine of added) {
    const twin = list.find((m) => m.key === machine.key && !sameName(m.name, machine.name))
    if (twin) {
      throw new Error(`${machine.name} has the same key as ${twin.name}, so one is a copy of the other. On ${machine.name}, delete the key, run "pulse-helper init" and pair again.`)
    }
    const at = list.findIndex((m) => sameName(m.name, machine.name))
    if (at >= 0 && list[at]?.address !== machine.address) {
      throw new Error(`${machine.name} is already paired at ${list[at]?.address}. If it moved, remove that one first.`)
    }
    if (at < 0) list.push(machine)
    else list[at] = machine
  }
  return list.map(lineOf).join('\n')
}

function removeFromList(saved: string, id: string): string {
  return parseSaved(saved).filter((m) => m.name !== id).map(lineOf).join('\n')
}

function listEntries(saved: string): ListEntry[] {
  return parseSaved(saved).map((m) => ({ id: m.name, title: m.name, subtitle: m.address }))
}

// Reading answers.

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function parseJSON(body: string): Record<string, unknown> | undefined {
  try {
    return record(JSON.parse(body))
  } catch {
    return undefined
  }
}

/** Takes the same time wherever the first difference is. */
function sameSignature(a: string, b: string): boolean {
  let difference = a.length ^ b.length
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return difference === 0
}

/** Text from a helper, fit to show. Anything shaped like a key is cut out. */
function said(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value.replace(/[0-9a-f]{64}/gi, '[key]').replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 200)
}

function duration(seconds: number): string {
  const [amount, unit] = seconds < 120 ? [seconds, 'second'] : seconds < 7200 ? [Math.round(seconds / 60), 'minute'] : [Math.round(seconds / 3600), 'hour']
  return `${amount} ${unit}${amount === 1 ? '' : 's'}`
}

function refusal(machine: Machine, status: number, payload: Record<string, unknown> | undefined, sentAt: number): HelperError {
  const code = typeof payload?.['error'] === 'string' ? payload['error'] : undefined
  const { name } = machine
  if (status === 401 && code === 'clock') {
    const time = payload?.['time']
    if (typeof time === 'number' && Number.isFinite(time)) {
      const off = Math.round(time - sentAt)
      const side = off < 0 ? 'behind' : 'ahead of'
      const amount = duration(Math.abs(off))
      return new HelperError(
        `The clock on ${name} is ${amount} ${side} this phone's. Check the time on ${name}; if it is right, set this phone to set its time automatically.`,
        `clock ${amount} ${off < 0 ? 'behind' : 'ahead'}`, status, code)
    }
    return new HelperError(`The clocks of ${name} and this phone differ too much. Check the time on both.`, 'clocks differ', status, code)
  }
  const text = said(payload?.['message'])
  return new HelperError(
    `${name} refused: ${text === '' ? `error ${status}` : text}${/[.!?]$/.test(text) ? '' : '.'}`,
    text === '' ? `error ${status}` : text.slice(0, 60), status, code)
}

function parseServices(payload: Record<string, unknown>): Service[] | undefined {
  const list = payload['services']
  if (!Array.isArray(list)) return undefined
  const found: Service[] = []
  const seen = new Set<string>()
  for (const item of list) {
    const entry = record(item)
    if (!entry) return undefined
    const { id, name, kind, state, critical } = entry
    if (typeof id !== 'string' || id === '' || typeof name !== 'string' || name === '' || seen.has(id)) return undefined
    if ((kind !== 'systemd' && kind !== 'docker') || typeof critical !== 'boolean') return undefined
    seen.add(id)
    const known = state === 'running' || state === 'stopped' || state === 'failed' || state === 'changing' || state === 'missing'
    found.push({ id, name, kind, critical, state: known ? state : 'unknown' })
  }
  return found
}

// Resources.

const STATUS: Record<ServiceState, Resource['status']> = {
  running: 'running', stopped: 'stopped', failed: 'stopped', changing: 'unknown', missing: 'unknown', unknown: 'unknown',
}

// Two ids for one request: a "Start again" confirmed for a stopped service must
// not go on to interrupt one that is running by now.
const ACTIONS = {
  restart: { title: 'Restart', from: ['running'], does: 'will stop and start again, and is unavailable meanwhile.' },
  start: { title: 'Start again', from: ['stopped'], does: 'will be restarted, which starts it again.' },
} as const

/** A machine name has no "|", so the first one ends it, whatever the service is called. */
function parseID(id: string): { machine: string; service: string } {
  const at = id.indexOf('|')
  if (at < 1) throw new Error('This is not a service. Refresh the list and try again.')
  return { machine: id.slice(0, at), service: id.slice(at + 1) }
}

function toResource(machine: Machine, service: Service): Resource {
  const note = service.state === 'failed' || service.state === 'changing' || service.state === 'missing' ? `, ${service.state}` : ''
  return {
    id: `${machine.name}|${service.id}`,
    name: service.name,
    host: machine.name,
    detail: `${service.kind} on ${machine.name}${note}`,
    status: STATUS[service.state],
    tags: [],
    isProtected: service.critical,
    isViewOnly: false,
  }
}

/** Stands for a machine that did not answer, so that it does not silently vanish. */
function toUnreachable(machine: Machine, why: string): Resource {
  return {
    id: `${machine.name}|`, name: machine.name, host: machine.name, detail: why,
    status: 'unknown', tags: [], isProtected: false, isViewOnly: false,
  }
}

function openSession(value: string, transport: Transport, crypto: Crypto, now: () => number): ExtensionSession {
  const machines = parseEntered(value)
  if (machines.length === 0) throw new Error('Add at least one pairing line.')
  const busy = new Set<string>()

  /** One signed request. Returns the payload of a verified 200 and throws for everything else. */
  async function call(machine: Machine, method: Method, path: string, body: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const { name, key } = machine
    const sentAt = Math.floor(now() / 1000)
    let nonce: string
    let signature: string
    try {
      nonce = crypto.randomHex(16)
      signature = crypto.hmacSha256(key, ['pulse1', method, path, String(sentAt), nonce, crypto.sha256(body)].join('\n'))
    } catch {
      // The original error is dropped: it may quote the key.
      throw new HelperError('This phone could not sign the request. Nothing was sent.', 'could not sign', 400)
    }

    let response: HttpResponse
    try {
      response = await transport({
        method,
        url: `${machine.address}${path}`,
        headers: {
          Accept: 'application/json',
          'Pulse-Time': String(sentAt),
          'Pulse-Nonce': nonce,
          'Pulse-Signature': signature,
          ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(method === 'POST' ? { body } : {}),
        ...(signal ? { signal } : {}),
      })
    } catch (error) {
      if (isAbort(error) && method === 'GET') throw new AbortError()
      throw new HelperError(`Could not reach ${name}.`, 'did not answer')
    }

    const { status } = response
    const envelope = parseJSON(response.body)
    const payload = envelope?.['payload']
    const given = envelope?.['signature']
    // The one unsigned answer the protocol has. Its content is not read.
    if (status === 401 && given === '') throw new HelperError(KEY_MISMATCH, 'key does not match', status, 'signature')

    let isSigned = false
    if (typeof payload === 'string' && typeof given === 'string') {
      try {
        const expected = crypto.hmacSha256(key, ['pulse1-answer', nonce, String(status), crypto.sha256(payload)].join('\n'))
        isSigned = sameSignature(expected, given)
      } catch {
        isSigned = false
      }
    }
    if (!isSigned || typeof payload !== 'string') {
      throw new HelperError(`The answer from ${name} was not signed with its key, so it was ignored.`, 'answer not signed')
    }
    const content = parseJSON(payload)
    if (status !== 200) throw refusal(machine, status, content, sentAt)
    if (!content) throw new HelperError(`${name} sent an answer that could not be read.`, 'unreadable answer')
    return content
  }

  async function services(machine: Machine, signal?: AbortSignal): Promise<{ list: Service[]; session: string }> {
    const content = await call(machine, 'GET', '/v1/services', '', signal)
    const list = parseServices(content)
    const session = content['session']
    if (!list || typeof session !== 'string' || !JOB.test(session)) throw new HelperError(`${machine.name} sent a list that could not be read.`, 'unreadable answer')
    return { list, session }
  }

  /** Every machine at once; one failing does not stop the others. */
  async function askAll(signal?: AbortSignal) {
    const answers = await Promise.all(machines.map(async (machine) => {
      try {
        return { machine, services: (await services(machine, signal)).list }
      } catch (error) {
        if (isAbort(error)) throw error
        const problem = error instanceof HelperError ? error : new HelperError(`Could not read ${machine.name}.`, 'could not be read')
        return { machine, problem }
      }
    }))
    if (signal?.aborted) throw new AbortError()
    return answers
  }

  async function jobState(machine: Machine, job: string, signal?: AbortSignal): Promise<TaskState> {
    let content: Record<string, unknown>
    try {
      content = await call(machine, 'GET', `/v1/jobs/${job}`, '', signal)
    } catch (error) {
      if (error instanceof HelperError && error.status === 404 && error.code === 'not-found') {
        return { state: 'unknown', message: `The helper on ${machine.name} no longer knows this restart, most likely because it restarted itself. Check the service before trying again.` }
      }
      throw error
    }
    const { state, message } = content
    if (state === 'running' || state === 'succeeded') return { state }
    if (state === 'failed') return { state, message: said(message) || 'The restart failed.' }
    if (state === 'unknown') return { state, message: `${said(message) || 'The result is not known'}. Check the service before trying again.` }
    throw new Error(`${machine.name} sent a result that could not be read.`)
  }

  /** The list, read again just before sending: what was confirmed must still be true. Gives the helper's session. */
  async function confirm(machine: Machine, serviceId: string, resource: Resource, action: keyof typeof ACTIONS): Promise<string> {
    let found: Service[]
    let session: string
    try {
      ;({ list: found, session } = await services(machine))
    } catch (error) {
      const message = error instanceof Error ? error.message : `Could not read ${machine.name}.`
      throw new Error(message === KEY_MISMATCH ? message : `Nothing was sent: ${message}`)
    }
    const label = `${resource.name} on ${machine.name}`
    const current = found.find((s) => s.id === serviceId)
    if (!current) throw new Error(`Nothing was sent: ${label} is no longer on the list. Refresh and try again.`)
    if (!(ACTIONS[action].from as readonly string[]).includes(STATUS[current.state])) {
      throw new Error(`Nothing was sent: ${label} is now ${current.state === 'unknown' ? 'in an unknown state' : current.state}, so this action no longer applies.`)
    }
    if (current.critical && !resource.isProtected) {
      throw new Error(`Nothing was sent: ${label} is now critical. Refresh and confirm again.`)
    }
    return session
  }

  return {
    async check(signal) {
      const answers = await askAll(signal)
      const answered = answers.flatMap((a) => (a.services ? [a.services] : []))
      if (answered.length === 0) {
        const first = answers[0]
        const message = first?.problem?.message ?? 'No machine answered.'
        // Most messages name the machine already.
        throw new Error(first && !message.includes(first.machine.name) ? `${first.machine.name}: ${message}` : message)
      }
      const count = answered.reduce((sum, list) => sum + list.length, 0)
      const reached = answered.length === machines.length ? `${machines.length}` : `${answered.length} of ${machines.length}`
      return `${reached} machine${machines.length === 1 ? '' : 's'}, ${count} service${count === 1 ? '' : 's'}`
    },

    async resources(signal) {
      return (await askAll(signal)).flatMap((answer) => (answer.services
        ? answer.services.map((s) => toResource(answer.machine, s))
        : [toUnreachable(answer.machine, answer.problem.short)]))
    },

    actions(resource) {
      const { service } = parseID(resource.id)
      if (service === '') return []
      return (Object.keys(ACTIONS) as (keyof typeof ACTIONS)[]).flatMap((id): ResourceAction[] => {
        const { title, from, does } = ACTIONS[id]
        if (!(from as readonly string[]).includes(resource.status)) return []
        return [{ id, title, risk: 'disruptive', consequence: `${resource.name} on ${resource.host ?? parseID(resource.id).machine} ${does}` }]
      })
    },

    async run(resource, actionId) {
      const { machine: machineName, service } = parseID(resource.id)
      const machine = machines.find((m) => m.name === machineName)
      if (!machine) throw new Error(`Nothing was sent: ${machineName} is no longer paired.`)
      if (service === '' || (actionId !== 'restart' && actionId !== 'start')) {
        throw new Error('Nothing was sent: this action does not exist.')
      }
      if (busy.has(resource.id)) throw new Error(`A restart of ${resource.name} on ${machine.name} is already being sent.`)
      busy.add(resource.id)
      try {
        const session = await confirm(machine, service, resource, actionId)
        let content: Record<string, unknown>
        try {
          content = await call(machine, 'POST', '/v1/restart', JSON.stringify({ id: service, session }))
        } catch (error) {
          const message = error instanceof Error ? error.message : `Could not reach ${machine.name}.`
          // A replay refusal means this very request arrived before, and may have run. An
          // unsigned "wrong key" could be anyone's, right after the key worked for the list.
          const isRefused = error instanceof HelperError && error.status !== undefined
            && REFUSED.includes(error.status) && error.code !== 'replay' && error.code !== 'signature'
          throw new Error(isRefused ? message : `${message} ${MAY_HAVE_STARTED}`)
        }
        const job = content['job']
        if (typeof job !== 'string' || !JOB.test(job)) {
          throw new Error(`${machine.name} did not return a job to follow. ${MAY_HAVE_STARTED}`)
        }
        return { id: job, poll: (signal?: AbortSignal) => jobState(machine, job, signal) }
      } finally {
        busy.delete(resource.id)
      }
    },
  }
}

export function createServices(options: { now?: () => number } = {}): Extension {
  const now = options.now ?? (() => Date.now())
  return {
    id: 'services',
    name: 'Services',
    summary: 'Restart named services on machines that run the Pulse helper.',
    provides: 'controls',
    fields: [
      { key: 'codes', label: 'Pairing lines', placeholder: 'pulse1|host-a|http://192.0.2.10:port|key', help: 'On each machine run "pulse-helper pair" and paste the line it prints.', secret: true, required: true, isList: true },
    ],
    open: (values, transport, crypto) => openSession(values['codes'] ?? '', transport, crypto, now),
    addToList,
    removeFromList,
    listEntries,
  }
}

export const services: Extension = createServices()
