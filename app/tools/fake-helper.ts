// A stand-in pulse-helper for UI tests: `bun tools/fake-helper.ts [port] [job ms]`.
// Loopback only, plain http. State lives in memory and resets on restart.

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

/** The key of the protocol examples. Only ever for this fake. */
export const FAKE_KEY = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f'

type State = 'running' | 'stopped' | 'failed' | 'changing' | 'missing'
export interface FakeService {
  id: string
  name: string
  kind: 'systemd' | 'docker'
  state: State
  since: number | null
  critical: boolean
  /** Its restart does not work. */
  fails?: true
}
interface Job { service: FakeService; done: number; isApplied: boolean }

function services(): FakeService[] {
  const unit = (id: string, state: State): FakeService => ({ id, name: id.replace(/\.service$/, ''), kind: 'systemd', state, since: null, critical: false })
  return [
    unit('nginx.service', 'running'),
    unit('worker@job_1.service', 'stopped'),
    unit('fsck@dev-disk-by\\x2dlabel-data.service', 'running'),
    { ...unit('backup.service', 'failed'), fails: true },
    { id: 'docker:plex', name: 'plex', kind: 'docker', state: 'running', since: 1_767_225_600, critical: false },
    { id: 'docker:nextcloud', name: 'nextcloud', kind: 'docker', state: 'running', since: 1_767_225_600, critical: true },
  ]
}

const sha256 = (text: string | Uint8Array) => createHash('sha256').update(text).digest('hex')

export interface FakeHelperOptions { port?: number; jobMs?: number; machine?: string; key?: string; now?: () => number }

export function startFakeHelper(options: FakeHelperOptions = {}) {
  const { port = 8765, jobMs = 2000, machine = 'host-a', key = FAKE_KEY, now = () => Date.now() } = options
  const all = services()
  let session = randomBytes(16).toString('hex')
  const jobs = new Map<string, Job>()
  const nonces = new Map<string, number>()
  const log: { time: number; method: string; path: string; status: number }[] = []
  const hmac = (text: string) => createHmac('sha256', Buffer.from(key, 'hex')).update(text).digest('hex')

  const settle = () => {
    for (const [id, job] of jobs) {
      if (!job.isApplied && now() >= job.done) {
        job.isApplied = true
        job.service.state = job.service.fails ? 'failed' : 'running'
        job.service.since = job.service.fails ? null : Math.floor(job.done / 1000)
      }
      if (now() >= job.done + 600_000) jobs.delete(id)
    }
  }

  const unsigned = () => Response.json({ payload: '{"error":"signature"}', signature: '' }, { status: 401 })

  function route(method: string, path: string, body: string): [number, unknown] {
    const fail = (status: number, error: string, message: string): [number, unknown] => [status, { error, message }]
    if (method === 'GET' && path === '/v1/services') {
      return [200, { machine, session, services: all.map(({ fails: _fails, ...rest }) => rest) }]
    }
    if (method === 'POST' && path === '/v1/restart') {
      let wanted: { id?: unknown; session?: unknown } | null = null
      try {
        wanted = JSON.parse(body) as typeof wanted
      } catch {
        wanted = null
      }
      const id = wanted?.id
      if (typeof id !== 'string' || typeof wanted?.session !== 'string') return fail(400, 'bad-request', 'The request could not be read')
      if (wanted.session !== session) return fail(409, 'stale', 'the helper was restarted since the list was read')
      const service = all.find((s) => s.id === id)
      if (!service) return fail(403, 'not-listed', 'That service is not on the list')
      if ([...jobs.values()].some((j) => j.service === service && !j.isApplied)) {
        return fail(409, 'busy', `${service.name} is already restarting`)
      }
      const job = randomBytes(16).toString('hex')
      service.state = 'changing'
      jobs.set(job, { service, done: now() + jobMs, isApplied: false })
      return [200, { job }]
    }
    const match = /^\/v1\/jobs\/([0-9a-f]{32})$/.exec(path)
    const job = method === 'GET' && match ? jobs.get(match[1] ?? '') : undefined
    if (!job) return fail(404, 'not-found', 'There is no such thing here')
    if (!job.isApplied) return [200, { state: 'running' }]
    return [200, job.service.fails
      ? { state: 'failed', message: `${job.service.name} stopped again right after starting` }
      : { state: 'succeeded' }]
  }

  async function answer(request: Request, path: string): Promise<Response> {
    // Refused before it is read.
    if (Number(request.headers.get('content-length') ?? 0) > 4096) return new Response('', { status: 400 })
    const body = new Uint8Array(await request.arrayBuffer())
    if (body.length > 4096) return new Response('', { status: 400 })
    const time = request.headers.get('pulse-time') ?? ''
    const nonce = request.headers.get('pulse-nonce') ?? ''
    const given = request.headers.get('pulse-signature') ?? ''
    if (!/^\d{1,12}$/.test(time) || !/^[0-9a-f]{32}$/.test(nonce) || !/^[0-9a-f]{64}$/.test(given)) return unsigned()
    const expected = hmac(['pulse1', request.method, path, time, nonce, sha256(body)].join('\n'))
    if (!timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(given, 'hex'))) return unsigned()

    const signed = (status: number, content: unknown) => {
      const payload = JSON.stringify(content)
      const signature = hmac(['pulse1-answer', nonce, String(status), sha256(payload)].join('\n'))
      return Response.json({ payload, signature }, { status })
    }
    const seconds = Math.floor(now() / 1000)
    if (Math.abs(seconds - Number(time)) > 60) {
      return signed(401, { error: 'clock', message: 'The clocks differ', time: seconds })
    }
    for (const [seen, at] of nonces) {
      if (seconds - at > 180) nonces.delete(seen)
    }
    if (nonces.has(nonce)) return signed(401, { error: 'replay', message: 'This request was already received' })
    nonces.set(nonce, seconds)
    settle()
    return signed(...route(request.method, path, new TextDecoder().decode(body)))
  }

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port,
    async fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === '/ctl/log') return Response.json(log)
      const path = `${url.pathname}${url.search}`
      const response = await answer(request, path)
      log.push({ time: now(), method: request.method, path, status: response.status })
      return response
    },
  })
  const address = `http://127.0.0.1:${server.port}`

  return {
    address,
    pairing: `pulse1|${machine}|${address}|${key}`,
    services: all,
    log,
    /** Forgets every job and changes its session, as a restarted helper does. */
    forgetJobs: () => { jobs.clear(); session = randomBytes(16).toString('hex') },
    stop: () => server.stop(true),
  }
}

if (import.meta.main) {
  const fake = startFakeHelper({ port: Number(process.argv[2] ?? 8765), jobMs: Number(process.argv[3] ?? 2000) })
  console.log(`Fake helper on ${fake.address}, log at ${fake.address}/ctl/log`)
  console.log(fake.pairing)
}
