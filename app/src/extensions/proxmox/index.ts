// Proxmox VE over its own API with an API token. Every answer is untrusted
// `unknown`, and anything that could act on the wrong guest refuses instead.

import { AbortError, isAbort, type HttpResponse, type Transport } from '../../core/http'
import type { Extension, ExtensionSession, Resource, ResourceAction, TaskState } from '../types'
import { chartsOf, factsOf, snapshotsOf } from './insight'

type GuestType = 'qemu' | 'lxc'
type Status = Resource['status']
type Method = 'GET' | 'POST'
interface Guest { node: string; type: GuestType; vmid: number }

const NODE = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/
const VMID = /^[1-9][0-9]{2,8}$/
// The same shape Proxmox's own decoder accepts.
const UPID = /^UPID:([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?):[0-9A-Fa-f]{8}:[0-9A-Fa-f]{8,9}:[0-9A-Fa-f]{8}:([^:\s/]+):([^:\s/]*):[^:\s/]+:$/

const ACTIONS: Record<string, Omit<ResourceAction, 'consequence'> & { does: string }> = {
  start: { id: 'start', title: 'Start', risk: 'normal', does: 'will be powered on.' },
  resume: { id: 'resume', title: 'Resume', risk: 'normal', does: 'will continue from where it was paused.' },
  reboot: { id: 'reboot', title: 'Reboot', risk: 'disruptive', does: 'will shut down and start again, and its services stop meanwhile.' },
  shutdown: { id: 'shutdown', title: 'Shut down', risk: 'disruptive', does: 'will be asked to shut down, and everything on it stops.' },
  stop: { id: 'stop', title: 'Force stop', risk: 'destructive', does: 'will lose power at once, and unsaved data can be lost.' },
}

const BY_STATUS: Record<Status, string[]> = {
  stopped: ['start'],
  running: ['reboot', 'shutdown', 'stop'],
  paused: ['resume', 'stop'],
  unknown: [],
}

// A frozen container cannot be resumed reliably through the API.
function allowed(status: Status, type: GuestType): string[] {
  return BY_STATUS[status].filter((id) => !(id === 'resume' && type === 'lxc'))
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function parseJSON(body: string): Record<string, unknown> | undefined {
  try {
    return record(JSON.parse(body))
  } catch {
    return undefined
  }
}

function toStatus(value: unknown): Status {
  if (value === 'running' || value === 'stopped') return value
  if (value === 'paused' || value === 'suspended' || value === 'prelaunch') return 'paused'
  return 'unknown'
}

function toTags(value: unknown): string[] {
  return typeof value === 'string' ? value.split(/[;,\s]+/).filter((t) => t !== '') : []
}

function usageOf(entry: Record<string, unknown>): Pick<Resource, 'usage'> {
  const { status, cpu, maxcpu, mem, maxmem, uptime } = entry
  if (status !== 'running' || typeof cpu !== 'number' || typeof mem !== 'number' || typeof maxmem !== 'number' || maxmem <= 0) return {}
  return {
    usage: {
      cpuPercent: Math.min(Math.max(cpu * 100, 0), 100),
      memoryPercent: Math.min(Math.max((mem / maxmem) * 100, 0), 100),
      uptimeSeconds: typeof uptime === 'number' ? uptime : 0,
      cores: typeof maxcpu === 'number' ? maxcpu : 0,
    },
  }
}

function detailOf(type: GuestType, vmid: number): string {
  return `${type === 'qemu' ? 'VM' : 'CT'} ${vmid}`
}

function parseID(id: string): Guest {
  const [node = '', type = '', vmid = '', ...rest] = id.split('/')
  if (rest.length > 0 || !NODE.test(node) || (type !== 'qemu' && type !== 'lxc') || !VMID.test(vmid)) {
    throw new Error('This is not a Proxmox guest. Refresh the list and try again.')
  }
  return { node, type, vmid: Number(vmid) }
}

function guestPath(guest: Guest): string {
  return `/nodes/${guest.node}/${guest.type}/${guest.vmid}`
}

/** One argument for a shell, whatever is in it. */
const quoted = (text: string) => `'${text.split("'").join(`'\\''`)}'`

// Parsed by hand: the URL class in React Native runtimes is incomplete, and the
// host checked here must be exactly the host that gets the token.
function parseBaseURL(raw: string): string {
  const match = /^(https?):\/\/(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9_.-]+)(?::([0-9]{1,5}))?\/?$/i.exec(raw.trim())
  const port = match?.[3]
  if (!match || (port !== undefined && (Number(port) < 1 || Number(port) > 65535))) {
    throw new Error('Enter the Proxmox address as https://name:8006, with nothing after the port.')
  }
  const scheme = (match[1] ?? '').toLowerCase()
  const host = (match[2] ?? '').toLowerCase()
  // Loopback never leaves the device; the fake server for UI tests needs it.
  const loopback = host === 'localhost' || host === '127.0.0.1' || host === '[::1]'
  if (scheme !== 'https' && !loopback) {
    throw new Error('Proxmox must be reached over https: the API token can stop machines.')
  }
  return `${scheme}://${host}${port === undefined ? '' : `:${port}`}`
}

const CHECK_FIRST = 'The action may have been started. Check the guest\'s status before trying again.'

function open(values: Record<string, string>, transport: Transport): ExtensionSession {
  const base = parseBaseURL(values['baseURL'] ?? '')
  const tokenId = (values['tokenId'] ?? '').trim()
  const secret = (values['tokenSecret'] ?? '').trim()
  if (!/^[^\s@!=;:/]+@[A-Za-z0-9._-]+![A-Za-z0-9._-]+$/.test(tokenId)) {
    throw new Error('The token ID must look like user@realm!name.')
  }
  if (!/^[A-Za-z0-9-]+$/.test(secret)) {
    throw new Error('The token secret is missing or has characters Proxmox never puts in one.')
  }
  const protectedTags = toTags(values['protectedTags']?.trim() ? values['protectedTags'] : 'critical')
    .map((t) => t.toLowerCase())
  const isProtected = (tags: string[]) => tags.some((t) => protectedTags.includes(t.toLowerCase()))
  const busy = new Set<string>()

  // What Proxmox said, when it said anything: often only the HTTP reason
  // phrase carries it, which Transport does not expose.
  function said(body: string): string {
    const json = parseJSON(body)
    const parts = [text(json?.['message'])]
    for (const [key, value] of Object.entries(record(json?.['errors']) ?? {})) {
      parts.push(`${key}: ${String(value)}`)
    }
    return parts.filter(Boolean).join(' ').split(secret).join('[secret]').replace(/\s+/g, ' ').trim().slice(0, 300)
  }

  function failure(method: Method, response: HttpResponse): Error {
    const { status } = response
    const detail = said(response.body)
    const quoted = detail ? ` Proxmox said: ${detail}` : ''
    let message: string
    if (status === 401) {
      message = 'Proxmox rejected the API token. Check the token ID, the secret and that it has not expired.'
    } else if (status === 403) {
      const privilege = /VM\.(Audit|PowerMgmt)/.exec(detail)?.[0] ?? (method === 'POST' ? 'VM.PowerMgmt' : 'VM.Audit')
      message = `The API token is missing the ${privilege} privilege on this guest.`
    } else if (status === 595 || status === 596) {
      message = 'Proxmox could not reach the node this guest is on.'
    } else {
      message = `Proxmox answered with error ${status}.`
    }
    // 4xx is a refusal and 595 never connected. Anything else, including 596
    // (lost while waiting for the node's answer), may have run.
    const unsure = method === 'POST' && status !== 595 && !(status >= 400 && status < 500 && status !== 408)
    return new Error(`${message}${quoted}${unsure ? ` ${CHECK_FIRST}` : ''}`)
  }

  async function call(method: Method, path: string, signal?: AbortSignal, params?: Record<string, string>): Promise<unknown> {
    let response: HttpResponse
    try {
      const headers: Record<string, string> = { Authorization: `PVEAPIToken=${tokenId}=${secret}`, Accept: 'application/json' }
      if (params) headers['Content-Type'] = 'application/x-www-form-urlencoded'
      response = await transport({
        method,
        url: `${base}/api2/json${path}`,
        headers,
        ...(params ? { body: Object.entries(params).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&') } : {}),
        ...(signal ? { signal } : {}),
      })
    } catch (error) {
      if (method === 'POST') throw new Error(`The connection to Proxmox was lost. ${CHECK_FIRST}`)
      // The original error is dropped: it may quote the request and its token.
      if (isAbort(error)) throw new AbortError()
      throw new Error('Could not reach Proxmox. Check the address, the network and that this phone trusts its certificate.')
    }
    if (response.status < 200 || response.status >= 300) throw failure(method, response)
    const json = parseJSON(response.body)
    if (!json || !('data' in json)) {
      throw new Error(`Proxmox sent an answer that could not be read.${method === 'POST' ? ` ${CHECK_FIRST}` : ''}`)
    }
    return json['data']
  }

  /**
   * Whether the token may change a guest's power state. Only a hint for the
   * buttons: Proxmox decides. So when this cannot be told, the answer is yes.
   */
  async function privilegeCheck(privilege: 'VM.PowerMgmt' | 'VM.Snapshot', signal?: AbortSignal): Promise<(vmid: number) => boolean> {
    let map: Record<string, unknown> | undefined
    try {
      map = record(await call('GET', '/access/permissions', signal))
    } catch (error) {
      if (isAbort(error)) throw error
    }
    if (!map || Object.keys(map).length === 0) return () => true
    const paths = map
    // The longest path wins. The value says whether a permission reaches the paths below.
    return (vmid) => {
      const own = record(paths[`/vms/${vmid}`])
      if (own) return privilege in own
      const above = record(paths['/vms']) ?? record(paths['/'])
      return Boolean(above?.[privilege])
    }
  }

  async function list(signal?: AbortSignal): Promise<Resource[]> {
    const [data, mayControl, maySnapshot] = await Promise.all([
      call('GET', '/cluster/resources?type=vm', signal),
      privilegeCheck('VM.PowerMgmt', signal),
      privilegeCheck('VM.Snapshot', signal),
    ])
    if (!Array.isArray(data)) throw new Error('Proxmox sent an answer that could not be read.')
    const found: Resource[] = []
    for (const item of data) {
      const entry = record(item)
      if (!entry || entry['template'] === 1 || entry['template'] === true) continue
      const { node, type, vmid } = entry
      if (typeof node !== 'string' || !NODE.test(node)) continue
      if ((type !== 'qemu' && type !== 'lxc') || typeof vmid !== 'number' || !VMID.test(String(vmid))) continue
      const tags = toTags(entry['tags'])
      found.push({
        id: `${node}/${type}/${vmid}`,
        name: text(entry['name']) ?? detailOf(type, vmid),
        node,
        detail: detailOf(type, vmid),
        status: toStatus(entry['status']),
        tags,
        isProtected: isProtected(tags),
        isViewOnly: !mayControl(vmid),
        canSnapshot: maySnapshot(vmid),
        ...usageOf(entry),
      })
    }
    return found
  }

  async function taskState(upid: string, signal?: AbortSignal): Promise<TaskState> {
    const match = UPID.exec(upid)
    if (!match) throw new Error('This is not a Proxmox task.')
    const [, node = '', type = '', vmid = ''] = match
    const data = record(await call('GET', `/nodes/${node}/tasks/${encodeURIComponent(upid)}/status`, signal))
    if (data?.['status'] === 'running') return { state: 'running' }
    if (data?.['status'] !== 'stopped') throw new Error('Proxmox sent a task status that could not be read.')
    const exit = text(data['exitstatus'])
    if (exit === undefined || !(exit === 'OK' || /^WARNINGS: \d+$/.test(exit))) {
      const message = exit?.split(secret).join('[secret]') ?? 'Proxmox gave no result for the task.'
      return { state: 'failed', message }
    }
    // For HA guests the task only hands the request to the HA manager, so the
    // real result is the guest reaching the state. It may change node meanwhile.
    if (type === 'hastart' || type === 'hastop') {
      const guest = (await list(signal)).find((r) => r.id.endsWith(`/${vmid}`))
      if (guest?.status !== (type === 'hastart' ? 'running' : 'stopped')) return { state: 'running' }
    }
    return { state: 'succeeded' }
  }

  return {
    async check(signal) {
      const version = text(record(await call('GET', '/version', signal))?.['version'])
      if (!version) throw new Error('This address did not answer like Proxmox VE.')
      return `Proxmox VE ${version}`
    },

    resources: list,

    actions(resource) {
      const { type } = parseID(resource.id)
      return allowed(resource.status, type).flatMap((id) => {
        const action = ACTIONS[id]
        if (!action) return []
        const { does, ...rest } = action
        return [{ ...rest, consequence: `${resource.name} (${resource.detail}) ${does}` }]
      })
    },

    async inspect(resource, signal) {
      const path = guestPath(parseID(resource.id))
      const problems: string[] = []
      let first: unknown
      // One part that fails must not hide the others.
      const part = async (what: string, address: string) => {
        try {
          return await call('GET', address, signal)
        } catch (error) {
          if (isAbort(error)) throw error
          first ??= error
          problems.push(`${what} could not be read.`)
          return undefined
        }
      }
      const [history, config, snapshots] = await Promise.all([
        part('Its history', `${path}/rrddata?timeframe=hour&cf=AVERAGE`),
        part('Its hardware', `${path}/config`),
        part('Its snapshots', `${path}/snapshot`),
      ])
      if (problems.length === 3) throw first
      return { ...chartsOf(history), facts: factsOf(config), snapshots: snapshotsOf(snapshots), problems }
    },

    unlock(resource) {
      const user = tokenId.slice(0, tokenId.lastIndexOf('!'))
      const grant = (title: string, path: string) => ({
        title,
        text: [
          'pveum role add PulseOperator --privs "VM.Audit VM.PowerMgmt VM.Snapshot" || pveum role modify PulseOperator --privs "VM.Audit VM.PowerMgmt VM.Snapshot"',
          `pveum acl modify ${path} --tokens ${quoted(tokenId)} --roles PulseOperator`,
        ].join('\n'),
        // A token never gets more than its user has. root@pam always has everything. For anyone
        // else this must stay a choice: it replaces the roles they inherit from above and from groups.
        ...(user === 'root@pam' ? {} : {
          also: {
            when: `Only if ${user} exists just for Pulse, it needs the same right. Do not run this for a person's own account: it replaces the rights that account inherits on these machines.`,
            text: `pveum acl modify ${path} --users ${quoted(user)} --roles PulseOperator`,
          },
        }),
      })
      return {
        where: 'Run it as root in the shell of a Proxmox node.',
        commands: [
          ...(resource ? [grant(`only ${resource.name}`, `/vms/${parseID(resource.id).vmid}`)] : []),
          grant('every machine', '/vms'),
        ],
        note: `The first line adds the role, or updates it if it already exists. A machine with a permission entry of its own stays as it is and needs its own command. Before you unlock everything, give the tag “${protectedTags[0] ?? 'critical'}” to the machines your phone needs to reach your network, such as the router, DNS and VPN: Pulse then asks for their name first.`,
      }
    },

    async snapshot(resource, name) {
      const guest = parseID(resource.id)
      const label = `${resource.name} (${detailOf(guest.type, guest.vmid)})`
      if (resource.canSnapshot === false) throw new Error(`Nothing was sent: the token may only look at ${label}, not take snapshots of it.`)
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name)) throw new Error(`Nothing was sent: “${name}” is not a Proxmox snapshot name.`)
      if (busy.has(resource.id)) throw new Error(`An action for ${label} is already being sent.`)
      busy.add(resource.id)
      try {
        const current = record(await call('GET', `${guestPath(guest)}/status/current`))
        if (!current) throw new Error('Proxmox sent an answer that could not be read.')
        const currentName = text(current['name']) ?? detailOf(guest.type, guest.vmid)
        if (currentName !== resource.name) {
          throw new Error(`Nothing was sent: ${detailOf(guest.type, guest.vmid)} is now named ${currentName}, not ${resource.name}. Refresh and try again.`)
        }
        if (current['template'] === 1 || current['template'] === true) throw new Error(`Nothing was sent: ${label} is now a template.`)
        if (toStatus(current['status']) === 'unknown') throw new Error(`Nothing was sent: ${label} is in an unknown state.`)
        // Containers have no memory to capture; a VM's snapshot carries its RAM.
        const params: Record<string, string> = { name, description: 'Taken by Pulse' }
        if (guest.type === 'qemu') params['vmstate'] = '1'
        const upid = await call('POST', `${guestPath(guest)}/snapshot`, undefined, params)
        if (typeof upid !== 'string' || !UPID.test(upid)) throw new Error(`Proxmox did not return a task to follow. ${CHECK_FIRST}`)
        return { id: upid, poll: (signal?: AbortSignal) => taskState(upid, signal) }
      } finally {
        busy.delete(resource.id)
      }
    },

    async run(resource, actionId) {
      const guest = parseID(resource.id)
      const label = `${resource.name} (${detailOf(guest.type, guest.vmid)})`
      if (resource.isViewOnly) throw new Error(`Nothing was sent: the token may only look at ${label}.`)
      if (busy.has(resource.id)) throw new Error(`An action for ${label} is already being sent.`)
      busy.add(resource.id)
      try {
        const current = record(await call('GET', `${guestPath(guest)}/status/current`))
        if (!current) throw new Error('Proxmox sent an answer that could not be read.')
        const name = text(current['name']) ?? detailOf(guest.type, guest.vmid)
        if (name !== resource.name) {
          throw new Error(`Nothing was sent: ${detailOf(guest.type, guest.vmid)} is now named ${name}, not ${resource.name}. Refresh and try again.`)
        }
        if (current['template'] === 1 || current['template'] === true) {
          throw new Error(`Nothing was sent: ${label} is now a template.`)
        }
        if (!resource.isProtected && isProtected(toTags(current['tags']))) {
          throw new Error(`Nothing was sent: ${label} is now protected. Refresh and confirm again.`)
        }
        // qmpstatus is absent for containers, and `status` says running for a paused VM.
        const status = current['status'] === 'running'
          ? toStatus(current['qmpstatus'] ?? current['status'])
          : toStatus(current['status'])
        if (!allowed(status, guest.type).includes(actionId)) {
          throw new Error(`Nothing was sent: ${label} is ${status === 'unknown' ? 'in an unknown state' : status}, so this action no longer applies.`)
        }
        const upid = await call('POST', `${guestPath(guest)}/status/${actionId}`)
        if (typeof upid !== 'string' || !UPID.test(upid)) {
          throw new Error(`Proxmox did not return a task to follow. ${CHECK_FIRST}`)
        }
        return { id: upid, poll: (signal?: AbortSignal) => taskState(upid, signal) }
      } finally {
        busy.delete(resource.id)
      }
    },
  }
}

export const proxmox: Extension = {
  id: 'proxmox',
  name: 'Proxmox VE',
  summary: 'Start, reboot, shut down and stop VMs and containers.',
  provides: 'controls',
  fields: [
    { key: 'baseURL', label: 'Address', placeholder: 'https://proxmox.example.com:8006', help: 'Proxmox signs its own certificate by default. Install its CA on this phone and trust it first, or use a name with a trusted certificate.', secret: false, required: true },
    { key: 'tokenId', label: 'Token ID', placeholder: 'user@realm!name', help: 'The token needs VM.Audit, VM.PowerMgmt and VM.Snapshot.', secret: false, required: true },
    { key: 'tokenSecret', label: 'Token secret', secret: true, required: true },
    { key: 'protectedTags', label: 'Protected tags', help: 'Guests with one of these tags also need their name typed.', secret: false, required: false, defaultValue: 'critical' },
  ],
  open,
}
