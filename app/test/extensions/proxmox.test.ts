import { describe, expect, test } from 'bun:test'
import { AbortError, NetworkError, type HttpRequest, type HttpResponse, type Transport } from '../../src/core/http'
import { proxmox } from '../../src/extensions/proxmox'
import type { Resource } from '../../src/extensions/types'

const SECRET = '11111111-2222-3333-4444-555555555555'
const VALUES = { baseURL: 'https://proxmox.example.com:8006', tokenId: 'user@pve!pulse', tokenSecret: SECRET }
const upidOf = (type: string, vmid = 100) =>
  `UPID:node-a:0000000A:0000000B:0000000C:${type}:${vmid}:user@pve!pulse:`
const UPID = upidOf('qmreboot')

const ok = (data: unknown): HttpResponse => ({ status: 200, body: JSON.stringify({ data }) })
type Handler = (request: HttpRequest) => HttpResponse | Error

function open(handler: Handler, values: Record<string, string> = VALUES) {
  const requests: HttpRequest[] = []
  const transport: Transport = async (request) => {
    requests.push(request)
    const answer = handler(request)
    if (answer instanceof Error) throw answer
    return answer
  }
  const session = proxmox.open(values, transport)
  return { session, requests, posts: () => requests.filter((r) => r.method === 'POST') }
}

const guest = (over: Partial<Resource> = {}): Resource => ({
  id: 'node-a/qemu/100', name: 'host-a', detail: 'VM 100', status: 'running', tags: [], isProtected: false, ...over,
})

const current = (status: string, over: Record<string, unknown> = {}) =>
  status === 'paused'
    ? { name: 'host-a', status: 'running', qmpstatus: 'paused', ...over }
    : { name: 'host-a', status, ...over }

/** A guest in `status` whose POSTs are answered by `post`. */
const serving = (status: string, post: Handler = () => ok(UPID), over: Record<string, unknown> = {}): Handler =>
  (request) => (request.method === 'POST' ? post(request) : ok(current(status, over)))

async function messageOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
  } catch (error) {
    const e = error as Error
    expect(`${e.message} ${e.stack} ${String(e.cause)}`).not.toContain(SECRET)
    return e.message
  }
  throw new Error('expected a failure')
}

describe('settings', () => {
  const opens = (baseURL: string) => () => proxmox.open({ ...VALUES, baseURL }, async () => ok(null))

  test('accepts https, and http only for loopback', () => {
    for (const url of ['https://proxmox.example.com:8006', 'https://192.0.2.1:8006/', 'https://[2001:db8::1]:8006',
      'http://localhost:8006', 'http://127.0.0.1:1234', 'http://[::1]:8006', 'HTTP://LocalHost']) {
      expect(opens(url)).not.toThrow()
    }
  })

  test('nothing else gets through', () => {
    for (const url of ['http://proxmox.example.com:8006', 'http://localhost.example.com', 'http://127.0.0.1.example.com',
      'http://example.com/localhost', 'http://localhost@example.com', 'http://localhost:80@example.com',
      'http://example.com#@localhost', 'http://example.com?localhost', 'http://localhost\\@example.com',
      'http://localhost.', 'http://192.0.2.1', 'http://[2001:db8::1]', 'ftp://localhost', 'localhost:8006',
      'https://user:pass@example.com', 'https://proxmox.example.com/?x=1', 'https://proxmox.example.com:99999',
      'https://proxmox.example.com/path', 'https://', '']) {
      expect(opens(url)).toThrow()
    }
    expect(opens('http://proxmox.example.com')).toThrow('https')
  })

  test('bad token values are refused without quoting them', () => {
    for (const over of [{ tokenId: SECRET }, { tokenId: 'user@pve' }, { tokenSecret: '' }, { tokenSecret: `${SECRET};x` },
      { baseURL: `https://proxmox.example.com/${SECRET}` }]) {
      let message = ''
      try {
        proxmox.open({ ...VALUES, ...over }, async () => ok(null))
      } catch (error) {
        message = (error as Error).message
      }
      expect(message).not.toBe('')
      expect(message).not.toContain(SECRET)
    }
  })

  test('the secret is only ever in the header', async () => {
    const { session, requests } = open(serving('running'))
    await session.run(guest(), 'reboot')
    for (const request of requests) {
      expect(request.url).not.toContain(SECRET)
      expect(request.headers['Authorization']).toBe(`PVEAPIToken=user@pve!pulse=${SECRET}`)
    }
  })
})

describe('reading', () => {
  test('check', async () => {
    const { session, requests } = open(() => ok({ version: '9.3.1' }))
    expect(await session.check()).toBe('Proxmox VE 9.3.1')
    expect(requests[0]?.url).toBe('https://proxmox.example.com:8006/api2/json/version')
  })

  test('resources', async () => {
    const row = { node: 'node-a', type: 'qemu', vmid: 100, name: 'host-a', status: 'running' }
    const { session, requests } = open(() => ok([
      { ...row, tags: 'a;b,c d' },
      { ...row, type: 'lxc', vmid: 101, status: 'stopped', tags: 'Critical' },
      { ...row, vmid: 102, status: 'prelaunch' },
      { ...row, vmid: 103, status: 'io-error', name: undefined },
      { ...row, vmid: 900, template: 1 },
      { ...row, node: '../x' }, { ...row, vmid: '104' }, { ...row, type: 'openvz' }, null,
    ]))
    const found = await session.resources()
    expect(requests[0]?.url).toEndWith('/api2/json/cluster/resources?type=vm')
    expect(found.map((r) => [r.id, r.name, r.detail, r.status, r.isProtected])).toEqual([
      ['node-a/qemu/100', 'host-a', 'VM 100', 'running', false],
      ['node-a/lxc/101', 'host-a', 'CT 101', 'stopped', true],
      ['node-a/qemu/102', 'host-a', 'VM 102', 'paused', false],
      ['node-a/qemu/103', 'VM 103', 'VM 103', 'unknown', false],
    ])
    expect(found[0]?.tags).toEqual(['a', 'b', 'c', 'd'])
  })

  test('configured protected tags replace the default', async () => {
    const { session } = open(
      () => ok([{ node: 'node-a', type: 'qemu', vmid: 100, tags: 'keep' }]),
      { ...VALUES, protectedTags: 'Keep, other' },
    )
    expect((await session.resources())[0]?.isProtected).toBe(true)
  })

  test('unreadable answers are refused', async () => {
    for (const body of ['', '<html>', '{}', '[]', '{"data":{}}']) {
      const { session } = open(() => ({ status: 200, body }))
      expect(await messageOf(session.resources())).toContain('could not be read')
    }
  })
})

describe('actions', () => {
  const expected = {
    stopped: ['start'],
    running: ['reboot', 'shutdown', 'stop'],
    paused: ['resume', 'stop'],
    unknown: [],
  } as const

  test('each status offers only what applies', () => {
    const { session } = open(() => ok(null))
    for (const status of ['stopped', 'running', 'paused', 'unknown'] as const) {
      expect(session.actions(guest({ status })).map((a) => a.id)).toEqual([...expected[status]])
    }
    expect(session.actions(guest({ id: 'node-a/lxc/101', status: 'paused' })).map((a) => a.id)).toEqual(['stop'])
    expect(session.actions(guest()).map((a) => a.risk)).toEqual(['disruptive', 'disruptive', 'destructive'])
  })

  test('every action from every status', async () => {
    for (const status of ['stopped', 'running', 'paused', 'io-error'] as const) {
      for (const action of ['start', 'resume', 'reboot', 'shutdown', 'stop', 'reset', '../current']) {
        const { session, posts } = open(serving(status))
        const list: readonly string[] = status === 'io-error' ? [] : expected[status]
        if (list.includes(action)) {
          await session.run(guest(), action)
          expect(posts().map((r) => r.url)).toEqual([
            `https://proxmox.example.com:8006/api2/json/nodes/node-a/qemu/100/status/${action}`,
          ])
        } else {
          expect(await messageOf(session.run(guest(), action))).toContain('Nothing was sent')
          expect(posts()).toHaveLength(0)
        }
      }
    }
  })

  test('status is read first, and qmpstatus counts', async () => {
    const { session, requests, posts } = open(serving('running', () => ok(UPID), { qmpstatus: 'paused' }))
    expect(await messageOf(session.run(guest(), 'reboot'))).toContain('paused')
    expect(requests[0]?.url).toEndWith('/nodes/node-a/qemu/100/status/current')
    expect(posts()).toHaveLength(0)
  })

  test('a changed name, new protection or a template stops the run', async () => {
    for (const over of [{ name: 'host-b' }, { name: undefined }, { name: 'HOST-A' }, { tags: 'critical' }, { template: 1 }]) {
      const { session, posts } = open(serving('running', () => ok(UPID), over))
      expect(await messageOf(session.run(guest(), 'stop'))).toContain('Nothing was sent')
      expect(posts()).toHaveLength(0)
    }
  })

  test('a failed status read sends nothing', async () => {
    const { session, posts } = open(() => new NetworkError('down'))
    expect(await messageOf(session.run(guest(), 'stop'))).toContain('Could not reach')
    expect(posts()).toHaveLength(0)
  })

  test('a lost answer sends exactly one POST', async () => {
    for (const lost of [new NetworkError(`sent ${SECRET}`), new AbortError(), new Error('timeout'),
      { status: 596, body: '' }, { status: 500, body: '' }, { status: 502, body: '' },
      { status: 200, body: '' }, ok(null), ok('not-a-task')]) {
      const { session, posts } = open(serving('running', () => lost))
      expect(await messageOf(session.run(guest(), 'reboot'))).toContain('may have been started')
      expect(posts()).toHaveLength(1)
    }
  })

  test('a refusal does not claim the action may have run', async () => {
    for (const status of [400, 401, 403, 595]) {
      const { session, posts } = open(serving('running', () => ({ status, body: '' })))
      expect(await messageOf(session.run(guest(), 'reboot'))).not.toContain('may have')
      expect(posts()).toHaveLength(1)
    }
  })

  test('a second tap while sending is refused', async () => {
    const { session, posts } = open(serving('running'))
    const first = session.run(guest(), 'reboot')
    expect(await messageOf(session.run(guest(), 'reboot'))).toContain('already')
    await first
    expect(posts()).toHaveLength(1)
    await session.run(guest(), 'reboot')
  })

  test('crafted ids never reach a path', async () => {
    for (const id of ['../qemu/100', 'node-a/qemu/100/../../x', 'node-a/storage/100', 'node-a/qemu/100?x=1',
      'node-a/qemu/1e3', 'node-a/qemu/', 'node-a%2f/qemu/100', 'node a/qemu/100', 'node-a/qemu/100\n', 'a.b/qemu/100', '']) {
      const { session, requests } = open(serving('running'))
      await messageOf(session.run(guest({ id }), 'stop'))
      expect(() => session.actions(guest({ id }))).toThrow()
      expect(requests).toHaveLength(0)
    }
  })
})

describe('snapshots', () => {
  const snapshotUPID = upidOf('snapshot', 100)
  const servingSnap = (status: string, post: Handler = () => ok(snapshotUPID), over: Record<string, unknown> = {}): Handler =>
    (request) => (request.method === 'POST' ? post(request) : ok(current(status, over)))

  test('a VM snapshot carries its RAM, a container does not', async () => {
    const { session, posts } = open(servingSnap('running'))
    await session.snapshot!(guest(), 'pulse-20261223-1200')
    expect(posts()[0]?.url).toEndWith('/nodes/node-a/qemu/100/snapshot')
    expect(posts()[0]?.body).toBe('name=pulse-20261223-1200&description=Taken%20by%20Pulse&vmstate=1')
    const lxc = open(servingSnap('running', () => ok(upidOf('snapshot', 101)), { name: 'host-b' }))
    await lxc.session.snapshot!(guest({ id: 'node-a/lxc/101', name: 'host-b' }), 'pulse-20261223-1200')
    expect(lxc.posts()[0]?.body).toBe('name=pulse-20261223-1200&description=Taken%20by%20Pulse')
  })

  test('refused before anything is sent', async () => {
    const { session, posts } = open(servingSnap('running'))
    expect(await messageOf(session.snapshot!(guest({ canSnapshot: false }), 'pulse-1'))).toContain('Nothing was sent')
    expect(await messageOf(session.snapshot!(guest(), 'bad name'))).toContain('Nothing was sent')
    expect(posts()).toHaveLength(0)
  })

  test('a changed name or an unknown state stops it', async () => {
    const { session, posts } = open(servingSnap('running', () => ok(snapshotUPID)))
    expect(await messageOf(session.snapshot!(guest({ name: 'other' }), 'pulse-1'))).toContain('Nothing was sent')
    expect(posts()).toHaveLength(0)
  })
})

describe('tasks', () => {
  async function poll(task: HttpResponse, upid = UPID, rows: unknown[] = []) {
    const { session, requests } = open((r) => {
      if (r.method === 'POST') return ok(upid)
      if (r.url.includes('/tasks/')) return task
      return r.url.includes('/cluster/') ? ok(rows) : ok(current('running'))
    })
    const handle = await session.run(guest(), 'stop')
    expect(handle.id).toBe(upid)
    return { state: await handle.poll(), requests }
  }

  test('running, success, warnings and failure', async () => {
    const { state, requests } = await poll(ok({ status: 'running' }))
    expect(state).toEqual({ state: 'running' })
    expect(requests.at(-1)?.url).toEndWith(`/nodes/node-a/tasks/${encodeURIComponent(UPID)}/status`)
    expect(requests.at(-1)?.url).toContain('user%40pve!pulse%3A')
    for (const exitstatus of ['OK', 'WARNINGS: 2']) {
      expect((await poll(ok({ status: 'stopped', exitstatus }))).state).toEqual({ state: 'succeeded' })
    }
    for (const exitstatus of ['got timeout', 'unexpected status', 'WARNINGS: x']) {
      expect((await poll(ok({ status: 'stopped', exitstatus }))).state).toEqual({ state: 'failed', message: exitstatus })
    }
    expect((await poll(ok({ status: 'stopped' }))).state.state).toBe('failed')
  })

  test('the node comes from the task', async () => {
    const { requests } = await poll(ok({ status: 'running' }), UPID.replace('node-a', 'node-b'))
    expect(requests.at(-1)?.url).toContain('/nodes/node-b/tasks/')
  })

  test('an HA task succeeds only once the guest reaches the state', async () => {
    const done = ok({ status: 'stopped', exitstatus: 'OK' })
    const row = { node: 'node-b', type: 'qemu', vmid: 100, status: 'running' }
    expect((await poll(done, upidOf('hastop'), [row])).state.state).toBe('running')
    expect((await poll(done, upidOf('hastop'), [{ ...row, status: 'stopped' }])).state.state).toBe('succeeded')
    expect((await poll(done, upidOf('hastart'), [row])).state.state).toBe('succeeded')
  })
})

describe('error messages', () => {
  const check = async (answer: HttpResponse | Error) => messageOf(open(() => answer).session.check())

  test('each status', async () => {
    expect(await check({ status: 401, body: '' })).toContain('rejected the API token')
    expect(await check({ status: 403, body: '' })).toContain('VM.Audit')
    expect(await check({ status: 595, body: '' })).toContain('node')
    expect(await check({ status: 596, body: '' })).toContain('node')
    expect(await check({ status: 500, body: '' })).toContain('500')
    expect(await check(new NetworkError(SECRET))).toContain('Could not reach')
    const post = open(serving('running', () => ({ status: 403, body: '' })))
    expect(await messageOf(post.session.run(guest(), 'stop'))).toContain('VM.PowerMgmt')
    const named = open(serving('running', () => (
      { status: 403, body: '{"data":null,"message":"Permission check failed (/vms/100, VM.Audit)\\n"}' })))
    expect(await messageOf(named.session.run(guest(), 'stop'))).toContain('missing the VM.Audit')
  })

  test('message and errors from the body, with the secret removed', async () => {
    const body = JSON.stringify({ data: null, message: `bad ${SECRET}`, errors: { vmid: `invalid ${SECRET}` } })
    const message = await check({ status: 400, body })
    expect(message).toContain('bad [secret]')
    expect(message).toContain('vmid: invalid [secret]')
  })

  test('an aborted read stays an abort', async () => {
    const error = await open(() => new AbortError()).session.check().catch((e: unknown) => e)
    expect((error as Error).name).toBe('AbortError')
  })
})
