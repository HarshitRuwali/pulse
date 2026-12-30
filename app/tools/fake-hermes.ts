// A stand-in Hermes A2A server for UI tests: `bun tools/fake-hermes.ts [port] [answer ms]`.
// Loopback only, plain http. Like Hermes it answers SendMessage only when the work is done,
// goes on when the caller hangs up, and keeps tasks in memory.

export const FAKE_HERMES_TOKEN = 'example-hermes-token'
export const FAKE_ANSWER = [
  'Verdict: can wait. A security update is installed, but the old kernel still runs.',
  'Cause: /run/reboot-required exists since the last nightly update.',
  'Fix:\n1. On host-a: sudo systemctl reboot\nIts services stop for about a minute.',
].join('\n')

type Mode = 'answer' | 'ask' | 'fail' | 'refuse'
interface Task { id: string; contextId: string; state: string; text: string }

export function startFakeHermes(options: { port?: number; answerMs?: number } = {}) {
  let { answerMs = 3000 } = options
  let mode: Mode = 'answer'
  const tasks: Task[] = []
  const questions: string[] = []
  const view = ({ id, contextId, state, text }: Task) => ({
    id, contextId,
    status: { state, ...(text ? { message: { role: 'ROLE_AGENT', parts: [{ text }] } } : {}) },
    ...(state === 'TASK_STATE_COMPLETED' ? { artifacts: [{ artifactId: id, parts: [{ text }] }] } : {}),
  })
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: options.port ?? 9900,
    idleTimeout: 60,
    async fetch(request) {
      const { pathname } = new URL(request.url)
      if (pathname === '/ctl/log') return Response.json(questions)
      if (pathname === '/.well-known/agent-card.json') return Response.json({ name: 'argus' })
      if (request.headers.get('authorization') !== `Bearer ${FAKE_HERMES_TOKEN}`) {
        return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32050, message: 'unauthorized' } }, { status: 401 })
      }
      const { id, method, params } = await request.json() as { id: string; method: string; params: { contextId?: string; message?: { contextId: string; parts: { text: string }[] } } }
      const ok = (result: unknown) => Response.json({ jsonrpc: '2.0', id, result })
      if (method === 'ListTasks') {
        return ok({ tasks: tasks.filter((t) => !params.contextId || t.contextId === params.contextId).reverse().slice(0, 1).map(view) })
      }
      if (method !== 'SendMessage' || !params.message) return Response.json({ jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } })
      questions.push(params.message.parts.map((p) => p.text).join('\n'))
      const task: Task = { id: `task-${tasks.length + 1}`, contextId: params.message.contextId, state: 'TASK_STATE_WORKING', text: '' }
      tasks.push(task)
      if (mode !== 'refuse') await new Promise((resolve) => { setTimeout(resolve, answerMs) })
      const [state, text] = {
        answer: ['TASK_STATE_COMPLETED', FAKE_ANSWER], ask: ['TASK_STATE_INPUT_REQUIRED', 'Which host do you mean?'],
        fail: ['TASK_STATE_FAILED', '[agent did not reply in time]'], refuse: ['TASK_STATE_REJECTED', 'Anti-loop protection'],
      }[mode] as [string, string]
      Object.assign(task, { state, text })
      return ok({ task: view(task) })
    },
  })
  return {
    address: `http://localhost:${server.port}`,
    questions,
    setAnswerMs: (ms: number) => { answerMs = ms },
    setMode: (next: Mode) => { mode = next },
    /** Forgets everything, as a restarted Hermes does. */
    forget: () => { tasks.length = 0 },
    stop: () => server.stop(true),
  }
}

if (import.meta.main) {
  const fake = startFakeHermes({ port: Number(process.argv[2] ?? 9900), answerMs: Number(process.argv[3] ?? 3000) })
  console.log(`Fake Hermes on ${fake.address}, token ${FAKE_HERMES_TOKEN}`)
}
