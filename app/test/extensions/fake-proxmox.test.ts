import { afterAll, expect, test } from 'bun:test'
import { proxmox } from '../../src/extensions/proxmox'
import type { TaskHandle } from '../../src/extensions/types'
import { FAKE_TOKEN_ID, FAKE_TOKEN_SECRET, startFakeProxmox } from '../../tools/fake-proxmox'

const fake = startFakeProxmox(0, 50)
afterAll(() => { fake.stop() })

const session = proxmox.open(
  { baseURL: fake.url, tokenId: FAKE_TOKEN_ID, tokenSecret: FAKE_TOKEN_SECRET },
  async ({ url, ...request }) => {
    const response = await fetch(url, request)
    return { status: response.status, body: await response.text() }
  },
)

const find = async (name: string) => {
  const found = (await session.resources()).find((r) => r.name === name)
  if (!found) throw new Error(name)
  return found
}
const finish = async (task: TaskHandle) => {
  for (;;) {
    const state = await task.poll()
    if (state.state !== 'running') return state
    await Bun.sleep(10)
  }
}

test('against the fake server', async () => {
  expect(await session.check()).toStartWith('Proxmox VE')
  expect((await session.resources()).map((r) => r.name)).not.toContain('base-image')
  expect((await find('host-core')).isProtected).toBe(true)

  expect(await finish(await session.run(await find('host-a'), 'shutdown'))).toEqual({ state: 'succeeded' })
  expect((await find('host-a')).status).toBe('stopped')
  expect((await finish(await session.run(await find('host-stuck'), 'shutdown'))).state).toBe('failed')
  expect((await find('host-stuck')).status).toBe('running')
  await finish(await session.run(await find('host-paused'), 'resume'))
  expect((await find('host-paused')).status).toBe('running')

  const log = await (await fetch(`${fake.url}/ctl/log`)).text()
  expect(log).toContain('/status/shutdown')
  expect(log).not.toContain(FAKE_TOKEN_SECRET)
})
