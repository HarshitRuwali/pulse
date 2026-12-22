// Hermes, asked over A2A 1.0 (JSON-RPC) with a token of its own. An answer can take
// minutes, longer than a phone keeps a connection, so a question is sent once under a
// conversation id chosen here and its answer is then looked up by that id.

import { allowsPlainHTTP, isTailscaleAddress, normalizeURL, urlHost } from '../../core/connection'
import { isAbort, type HttpResponse, type Transport } from '../../core/http'
import type { Assistant, Extension, ExtensionSession, TriageState } from '../types'

const MAX_ANSWER = 12_000
const UNREADABLE = 'Hermes sent an answer that could not be read.'

/** Hermes said no, so nothing was started. Anything else thrown leaves that open. */
export class RefusedError extends Error {
  constructor(message: string, readonly isBusy = false) { super(message) }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

const isThisDevice = (host: string) => ['localhost', '127.0.0.1', '[::1]'].includes(host.toLowerCase())

function parseAddress(value: string): string {
  let address: string
  try {
    address = normalizeURL(value)
  } catch {
    throw new Error('The address is not valid. It looks like https://hermes.example.com.')
  }
  const host = urlHost(address)
  // The token travels in every request, so plain http is only for a path that is encrypted anyway.
  // For a Tailscale address the transport also checks, each time, that Tailscale is on.
  if (address.startsWith('http://') && !(allowsPlainHTTP(host) && (isTailscaleAddress(host) || isThisDevice(host)))) {
    throw new Error('Plain http would show the token to the network. Use https, or the Tailscale IP address of the machine.')
  }
  return address
}

function textOf(message: unknown): string {
  const parts = record(message)?.['parts']
  if (!Array.isArray(parts)) return ''
  return parts.map((part) => record(part)?.['text']).filter((t): t is string => typeof t === 'string').join('\n')
}

function toState(value: unknown): TriageState {
  const task = record(value)
  const status = record(task?.['status'])
  const state = status?.['state']
  const artifacts = Array.isArray(task?.['artifacts']) ? task['artifacts'] : []
  const text = (artifacts.map(textOf).filter(Boolean).join('\n\n') || textOf(status?.['message'])).trim().slice(0, MAX_ANSWER)
  switch (state) {
    case 'TASK_STATE_SUBMITTED':
    case 'TASK_STATE_WORKING':
      return { state: 'working' }
    case 'TASK_STATE_COMPLETED':
      return text ? { state: 'answered', text } : { state: 'failed', message: 'Hermes finished without an answer.' }
    case 'TASK_STATE_INPUT_REQUIRED':
      return { state: 'asks', text: text || 'Hermes needs to know more.' }
    case 'TASK_STATE_FAILED':
    case 'TASK_STATE_CANCELED':
    case 'TASK_STATE_REJECTED':
      // Hermes' own words for these are for its log.
      if (/^\[(task orphaned|agent did not reply)/.test(text)) {
        return { state: 'failed', message: 'Hermes ran out of time. Ask again, or raise A2A_REPLY_TIMEOUT there.' }
      }
      return { state: 'failed', message: text || 'Hermes could not finish this.' }
    default:
      throw new Error(UNREADABLE)
  }
}

function openSession(baseURL: string, token: string, transport: Transport, randomHex: (bytes: number) => string): ExtensionSession {
  const headers = { Accept: 'application/json', Authorization: `Bearer ${token}` }

  function parse(response: HttpResponse): Record<string, unknown> {
    if (response.status === 401) throw new RefusedError('Hermes does not accept this token.')
    if (response.status === 403) throw new RefusedError('Hermes knows this token but does not trust its name. Add it to A2A_TRUSTED_PEERS there.')
    if (response.status === 429) throw new RefusedError('Hermes is getting too many requests. Try again in a minute.', true)
    let body: Record<string, unknown> | undefined
    try {
      body = record(JSON.parse(response.body))
    } catch {
      body = undefined
    }
    const error = record(body?.['error'])
    if (error) throw new RefusedError(`Hermes refused: ${String(error['message'] ?? 'no reason given').slice(0, 200)}`)
    const result = record(body?.['result'])
    if (response.status !== 200 || !result) throw new Error(`${UNREADABLE} Is this the address of its A2A server?`)
    return result
  }

  async function call(method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    return parse(await transport({
      method: 'POST',
      url: `${baseURL}/`,
      headers: { ...headers, 'Content-Type': 'application/json', 'A2A-Version': '1.0' },
      body: JSON.stringify({ jsonrpc: '2.0', id: randomHex(8), method, params }),
      ...(signal ? { signal } : {}),
    }))
  }

  const assistant: Assistant = {
    async ask(conversation, text) {
      const result = await call('SendMessage', {
        message: { role: 'ROLE_USER', messageId: randomHex(16), contextId: conversation, parts: [{ text, mediaType: 'text/plain' }] },
        // Hermes waits for the answer all the same; other servers may reply at once.
        configuration: { returnImmediately: true },
      })
      if (!record(result['task']) && record(result['message'])) {
        const answer = textOf(result['message']).trim().slice(0, MAX_ANSWER)
        if (answer) return { state: 'answered', text: answer }
      }
      return toState(result['task'])
    },
    async read(conversation, signal) {
      const { tasks } = await call('ListTasks', { contextId: conversation, pageSize: 1, includeArtifacts: true }, signal)
      if (!Array.isArray(tasks)) throw new Error(UNREADABLE)
      // Checked here too: a server that ignores the filter would hand over another answer.
      const mine = tasks.find((task) => record(task)?.['contextId'] === conversation)
      return mine === undefined ? { state: 'none' } : toState(mine)
    },
  }

  return {
    async check(signal) {
      // The card is public, so only a call shows that the token works.
      await call('ListTasks', { pageSize: 1 }, signal)
      try {
        const card = await transport({ method: 'GET', url: `${baseURL}/.well-known/agent-card.json`, headers: { Accept: 'application/json' }, ...(signal ? { signal } : {}) })
        const name = record(JSON.parse(card.body))?.['name']
        if (card.status === 200 && typeof name === 'string' && name.trim()) return name.trim().slice(0, 60)
      } catch (error) {
        if (isAbort(error)) throw error
      }
      return 'Hermes'
    },
    // It answers questions; there is nothing to list or switch.
    resources: () => Promise.resolve([]),
    actions: () => [],
    run: () => Promise.reject(new Error('Nothing was sent: Hermes has no actions.')),
    assistant,
  }
}

export const hermes: Extension = {
  id: 'hermes',
  name: 'Hermes',
  summary: 'Asks your Hermes agent to find out why an alert fires and how to fix it.',
  provides: 'triage',
  fields: [
    { key: 'baseURL', label: 'Address', placeholder: 'https://hermes.example.com', help: 'Its A2A server, port 9900 unless you changed it. Plain http works with a Tailscale IP address.', secret: false, required: true },
    { key: 'token', label: 'Token', help: 'One made for this phone in A2A_PEER_TOKENS. Whoever has it can ask this agent for anything it is able to do.', secret: true, required: true },
  ],
  open: (values, transport, crypto) => openSession(parseAddress(values['baseURL'] ?? ''), values['token'] ?? '', transport, (n) => crypto.randomHex(n)),
}
