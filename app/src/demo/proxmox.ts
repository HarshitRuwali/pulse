// An invented Proxmox VE.

import type { HttpResponse } from '../core/http'
import { json, splitURL, type DemoRequest } from './request'

export const FAKE_TOKEN_ID = 'user@pve!pulse'
export const FAKE_TOKEN_SECRET = '00000000-0000-0000-0000-000000000000'

type Status = 'running' | 'stopped' | 'paused'
interface Guest {
  vmid: number
  type: 'qemu' | 'lxc'
  name: string
  status: Status
  tags: string
  template?: 1
  shutdownFails?: true
  taken?: string[]
}
interface Task { done: number; exit: string; apply: () => void }

const NODE = 'node-a'

function guests(): Guest[] {
  return [
    { vmid: 100, type: 'qemu', name: 'host-a', status: 'running', tags: 'web' },
    { vmid: 101, type: 'lxc', name: 'host-b', status: 'running', tags: '' },
    { vmid: 102, type: 'qemu', name: 'host-c', status: 'stopped', tags: '' },
    { vmid: 103, type: 'qemu', name: 'host-stuck', status: 'running', tags: '', shutdownFails: true },
    { vmid: 104, type: 'qemu', name: 'host-core', status: 'running', tags: 'critical;net' },
    { vmid: 105, type: 'qemu', name: 'host-paused', status: 'paused', tags: '' },
    // No Grafana host has this name.
    { vmid: 300, type: 'qemu', name: 'work-vm', status: 'running', tags: 'work' },
    { vmid: 900, type: 'qemu', name: 'base-image', status: 'stopped', tags: '', template: 1 },
  ]
}

const NEXT: Record<string, { from: Status[]; to: Status }> = {
  start: { from: ['stopped'], to: 'running' },
  resume: { from: ['paused'], to: 'running' },
  reboot: { from: ['running'], to: 'running' },
  shutdown: { from: ['running'], to: 'stopped' },
  stop: { from: ['running', 'paused'], to: 'stopped' },
}

/**
 * Answers like Proxmox VE, from memory: statuses change, tasks take time and one
 * always fails. Also the app's demo mode, so it must run on the phone.
 */
export function demoProxmox(taskMs = 2000, onChange: (name: string, isRunning: boolean) => void = () => {}) {
  const all = guests()
  const tasks = new Map<string, Task>()
  const log: { time: number; method: string; path: string; status: number }[] = []
  let serial = 0
  /** Like a token that may only control VM 100. */
  let viewOnly = false

  const settle = () => {
    for (const task of tasks.values()) {
      if (Date.now() >= task.done) {
        task.apply()
        task.apply = () => {}
      }
    }
  }
  const data = (value: unknown) => json({ data: value })
  const fail = (status: number, message: string) => json({ data: null, message }, status)

  function route(method: string, rawPath: string, auth: string | undefined, body?: string): HttpResponse {
    if (auth !== `PVEAPIToken=${FAKE_TOKEN_ID}=${FAKE_TOKEN_SECRET}`) return { status: 401, body: '' }
    const path = rawPath.replace(/^\/api2\/json/, '')
    if (method === 'GET' && path === '/version') return data({ version: '9.0.0', release: '9.0' })
    if (method === 'GET' && path === '/cluster/resources') {
      return data(all.map((g) => ({
        id: `${g.type}/${g.vmid}`, node: NODE, type: g.type, vmid: g.vmid, name: g.name,
        status: g.status, tags: g.tags, template: g.template ?? 0,
        ...(g.status === 'stopped' ? {} : { cpu: 0.07 * (g.vmid % 5 + 1), maxcpu: 4, mem: 2.5e9, maxmem: 4e9, uptime: 86_400 * (g.vmid % 9 + 1) }),
      })))
    }

    if (method === 'GET' && path === '/access/permissions') {
      return data(viewOnly
        ? { '/vms': { 'VM.Audit': 1 }, '/vms/100': { 'VM.Audit': 1, 'VM.PowerMgmt': 1, 'VM.Snapshot': 1 } }
        : { '/vms': { 'VM.Audit': 1, 'VM.PowerMgmt': 1, 'VM.Snapshot': 1 } })
    }

    const snapPath = /^\/nodes\/node-a\/(qemu|lxc)\/(\d+)\/snapshot$/.exec(path)
    const snapGuest = all.find((g) => g.type === snapPath?.[1] && g.vmid === Number(snapPath?.[2]))
    if (snapPath && snapGuest) {
      if (method === 'POST') {
        const form = new Map((body ?? '').split('&').filter(Boolean).map((pair) => {
          const [k, v] = pair.split('=', 2)
          return [decodeURIComponent(k ?? ''), decodeURIComponent(v ?? '')] as const
        }))
        const name = form.get('name')
        if (!name) return fail(400, 'no name')
        const hex = (++serial).toString(16).padStart(8, '0').toUpperCase()
        const upid = `UPID:${NODE}:${hex}:${hex}:${hex}:snapshot:${snapGuest.vmid}:${FAKE_TOKEN_ID}:`
        tasks.set(upid, { done: Date.now() + taskMs, exit: 'OK', apply: () => { snapGuest.taken = [...(snapGuest.taken ?? []), name] } })
        return data(upid)
      }
      return data(describe(snapGuest, 'snapshot'))
    }

    const taskPath = /^\/nodes\/node-a\/tasks\/([^/]+)\/status$/.exec(path)
    if (method === 'GET' && taskPath) {
      const upid = decodeURIComponent(taskPath[1] ?? '')
      const task = tasks.get(upid)
      if (!task) return fail(400, 'no such task')
      return data(Date.now() < task.done
        ? { upid, node: NODE, status: 'running' }
        : { upid, node: NODE, status: 'stopped', exitstatus: task.exit })
    }

    const about = /^\/nodes\/node-a\/(qemu|lxc)\/(\d+)\/(rrddata|config|snapshot)$/.exec(path)
    const subject = all.find((g) => g.type === about?.[1] && g.vmid === Number(about?.[2]))
    if (method === 'GET' && about && subject) return data(describe(subject, about[3] ?? ''))

    const guestPath = /^\/nodes\/node-a\/(qemu|lxc)\/(\d+)\/status\/([a-z]+)$/.exec(path)
    const guest = all.find((g) => g.type === guestPath?.[1] && g.vmid === Number(guestPath?.[2]))
    if (!guestPath || !guest) return fail(500, 'Configuration file does not exist')
    const action = guestPath[3] ?? ''
    if (method === 'GET' && action === 'current') {
      return data({
        vmid: guest.vmid, name: guest.name, tags: guest.tags,
        status: guest.status === 'stopped' ? 'stopped' : 'running',
        ...(guest.type === 'qemu' ? { qmpstatus: guest.status } : {}),
      })
    }
    const next = NEXT[action]
    if (method !== 'POST' || !next) return { status: 501, body: '' }
    if (!next.from.includes(guest.status)) return fail(500, `VM ${guest.vmid} is ${guest.status}`)
    const fails = action === 'shutdown' && guest.shutdownFails === true
    const hex = (++serial).toString(16).padStart(8, '0').toUpperCase()
    const upid = `UPID:${NODE}:${hex}:${hex}:${hex}:${guest.type === 'qemu' ? 'qm' : 'vz'}${action}:${guest.vmid}:${FAKE_TOKEN_ID}:`
    tasks.set(upid, {
      done: Date.now() + taskMs,
      exit: fails ? 'VM quit/powerdown failed - got timeout' : 'OK',
      apply: () => { if (!fails) { guest.status = next.to; onChange(guest.name, next.to === 'running') } },
    })
    return data(upid)
  }

  function describe(guest: Guest, what: string): unknown {
    const now = Math.floor(Date.now() / 60_000) * 60
    if (what === 'rrddata') {
      return Array.from({ length: 60 }, (_, i) => {
        const time = now - (59 - i) * 60
        const wave = 1 + Math.sin(i / 6 + guest.vmid) / 2
        // Proxmox leaves the values out while a guest is off.
        return guest.status === 'stopped' ? { time } : {
          time, cpu: 0.05 * (guest.vmid % 5 + 1) * wave, maxcpu: 4, mem: 2.2e9 + 2e8 * wave, maxmem: 4e9,
          netin: 9e4 * wave, netout: 4e4 * wave, diskread: 2e4 * wave, diskwrite: 1.6e5 * wave,
        }
      })
    }
    if (what === 'snapshot') {
      const taken = (guest.taken ?? []).map((name, i) => ({ name, snaptime: now - 60 * (i + 1) }))
      return [...taken, { name: 'before-upgrade', snaptime: now - 6 * 86_400 }, { name: 'current', digest: 'x', running: 1 }]
    }
    return guest.type === 'qemu'
      ? { name: guest.name, ostype: 'l26', cores: 4, sockets: 1, memory: '4096', onboot: 1, scsi0: `local-lvm:vm-${guest.vmid}-disk-0,size=64G`, ide2: 'none,media=cdrom', net0: 'virtio=02:00:00:00:00:01,bridge=vmbr0,tag=20' }
      : { hostname: guest.name, ostype: 'debian', cores: 2, memory: 2048, rootfs: `local-lvm:vm-${guest.vmid}-disk-0,size=16G`, net0: 'name=eth0,bridge=vmbr0,ip=dhcp' }
  }

  return {
    answer(request: DemoRequest): HttpResponse {
      const { rawPath } = splitURL(request.url)
      settle()
      const response = route(request.method, rawPath, request.headers['authorization'], request.body)
      log.push({ time: Date.now(), method: request.method, path: request.url.replace(/^[a-z]+:\/\/[^/]*/i, ''), status: response.status })
      return response
    },
    log,
    setTaskMs: (ms: number) => { taskMs = ms },
    setViewOnly: (on: boolean) => { viewOnly = on },
  }
}
