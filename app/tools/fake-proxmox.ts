// A stand-in Proxmox VE for UI tests: `bun tools/fake-proxmox.ts [port]`.
// Loopback only, plain http. State lives in memory and resets on restart.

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

export function startFakeProxmox(port = 8006, taskMs = 2000) {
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
  const data = (value: unknown) => Response.json({ data: value })
  const fail = (status: number, message: string) => Response.json({ data: null, message }, { status })

  function route(method: string, url: URL, auth: string | null): Response {
    if (auth !== `PVEAPIToken=${FAKE_TOKEN_ID}=${FAKE_TOKEN_SECRET}`) return new Response('', { status: 401 })
    const path = url.pathname.replace(/^\/api2\/json/, '')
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
        ? { '/vms': { 'VM.Audit': 1 }, '/vms/100': { 'VM.Audit': 1, 'VM.PowerMgmt': 1 } }
        : { '/vms': { 'VM.Audit': 1, 'VM.PowerMgmt': 1 } })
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
    if (method !== 'POST' || !next) return new Response('', { status: 501 })
    if (!next.from.includes(guest.status)) return fail(500, `VM ${guest.vmid} is ${guest.status}`)
    const fails = action === 'shutdown' && guest.shutdownFails === true
    const hex = (++serial).toString(16).padStart(8, '0').toUpperCase()
    const upid = `UPID:${NODE}:${hex}:${hex}:${hex}:${guest.type === 'qemu' ? 'qm' : 'vz'}${action}:${guest.vmid}:${FAKE_TOKEN_ID}:`
    tasks.set(upid, {
      done: Date.now() + taskMs,
      exit: fails ? 'VM quit/powerdown failed - got timeout' : 'OK',
      apply: () => { if (!fails) guest.status = next.to },
    })
    return data(upid)
  }

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port,
    fetch(request: Request) {
      const url = new URL(request.url)
      if (url.pathname === '/ctl/log') return Response.json(log)
      settle()
      const response = route(request.method, url, request.headers.get('authorization'))
      log.push({ time: Date.now(), method: request.method, path: url.pathname + url.search, status: response.status })
      return response
    },
  })
  return { url: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true), log, setTaskMs: (ms: number) => { taskMs = ms }, setViewOnly: (on: boolean) => { viewOnly = on } }
}

if (import.meta.main) {
  const fake = startFakeProxmox(Number(process.argv[2] ?? 8006))
  console.log(`Fake Proxmox on ${fake.url}\nToken ID: ${FAKE_TOKEN_ID}\nToken secret: ${FAKE_TOKEN_SECRET}`)
}
