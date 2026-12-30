import { expect, test } from 'bun:test'
import type { Transport } from '../../src/core/http'
import { proxmox } from '../../src/extensions/proxmox'

const guest = (vmid: number, more: object = {}) => ({ node: 'node-a', type: 'qemu', vmid, name: `g${vmid}`, status: 'running', ...more })
/** Names of the guests whose buttons work, for one answer about the token's permissions. */
async function controllable(permissions: unknown, status = 200): Promise<string[]> {
  const transport: Transport = async ({ url }) => (url.endsWith('/access/permissions')
    ? { status, body: JSON.stringify({ data: permissions }) }
    : { status: 200, body: JSON.stringify({ data: [guest(100), guest(101)] }) })
  const session = proxmox.open({ baseURL: 'https://proxmox.example.com', tokenId: 'a@pve!b', tokenSecret: '1-2' }, transport)
  const list = await session.resources()
  // Locked or not, a page can say what there would be to do. Running it is another matter.
  for (const r of list) expect(session.actions(r).map((a) => a.id)).toEqual(['reboot', 'shutdown', 'stop'])
  return list.filter((r) => !r.isViewOnly).map((r) => r.name)
}
const look = { 'VM.Audit': 1 }
const control = { 'VM.Audit': 1, 'VM.PowerMgmt': 1 }

test('snapshots need VM.Snapshot, on their own', async () => {
  const transport: Transport = async ({ url }) => (url.endsWith('/access/permissions')
    ? { status: 200, body: JSON.stringify({ data: { '/vms': { 'VM.Audit': 1, 'VM.PowerMgmt': 1 } } }) }
    : { status: 200, body: JSON.stringify({ data: [guest(100)] }) })
  const session = proxmox.open({ baseURL: 'https://proxmox.example.com', tokenId: 'a@pve!b', tokenSecret: '1-2' }, transport)
  expect((await session.resources())[0]?.canSnapshot).toBe(false)
  expect(session.unlock?.().commands[0]?.text).toContain('VM.Snapshot')
})
test('the closest path decides', async () => {
  expect(await controllable({ '/vms': look })).toEqual([])
  expect(await controllable({ '/vms': control })).toEqual(['g100', 'g101'])
  expect(await controllable({ '/': control })).toEqual(['g100', 'g101'])
  expect(await controllable({ '/vms': look, '/vms/100': control })).toEqual(['g100'])
  expect(await controllable({ '/vms': control, '/vms/100': look })).toEqual(['g101'])
})
test('a permission that is not passed down does not count below', async () => {
  expect(await controllable({ '/vms': { 'VM.PowerMgmt': 0 } })).toEqual([])
  expect(await controllable({ '/vms/100': { 'VM.PowerMgmt': 0 } })).toEqual(['g100'])
})
test('when it cannot be told, buttons stay and Proxmox decides', async () => {
  expect(await controllable({}, 200)).toEqual(['g100', 'g101'])
  expect(await controllable(null, 200)).toEqual(['g100', 'g101'])
  expect(await controllable({}, 403)).toEqual(['g100', 'g101'])
})
test('usage only for running guests with real numbers', async () => {
  const list = [guest(100, { cpu: 0.5, maxcpu: 2, mem: 1, maxmem: 4, uptime: 60 }), guest(101, { cpu: 'x', mem: 1, maxmem: 0 }), guest(102, { status: 'stopped', cpu: 0, mem: 0, maxmem: 4 })]
  const session = proxmox.open({ baseURL: 'https://proxmox.example.com', tokenId: 'a@pve!b', tokenSecret: '1-2' }, async () => ({ status: 200, body: JSON.stringify({ data: list }) }))
  expect((await session.resources()).map((r) => r.usage)).toEqual([{ cpuPercent: 50, memoryPercent: 25, uptimeSeconds: 60, cores: 2 }, undefined, undefined])
})
test('a view-only guest is refused before anything is sent', async () => {
  const seen: string[] = []
  const session = proxmox.open({ baseURL: 'https://proxmox.example.com', tokenId: 'a@pve!b', tokenSecret: '1-2' }, async ({ method, url }) => {
    seen.push(method)
    return { status: 200, body: JSON.stringify({ data: url.endsWith('/access/permissions') ? { '/vms': look } : [guest(100)] }) }
  })
  const [only] = await session.resources()
  const before = seen.length
  expect(session.run(only as never, 'reboot')).rejects.toThrow('Nothing was sent')
  expect(seen.length).toBe(before)
})
test('the unlock commands name this token, and quote it for a shell', () => {
  const session = (tokenId: string) => proxmox.open({ baseURL: 'https://proxmox.example.com', tokenId, tokenSecret: '1-2' }, async () => ({ status: 500, body: '' }))
  const how = session("o'x@pve!phone").unlock?.({ id: 'node-a/qemu/100', name: 'a' } as never)
  expect(how?.commands.map((c) => c.title)).toEqual(['only a', 'every machine'])
  expect(how?.commands[0]?.text).toContain(`pveum acl modify /vms/100 --tokens 'o'\\''x@pve!phone' --roles PulseOperator`)
  expect(how?.commands[1]?.also?.text).toBe(`pveum acl modify /vms --users 'o'\\''x@pve' --roles PulseOperator`)
  expect(JSON.stringify(how)).not.toContain('1-2')
  // Granting to a user replaces what they inherit, so it is never part of the main command.
  for (const { text } of how?.commands ?? []) expect(text).not.toContain('--users')
  expect(session('root@pam!x').unlock?.().commands.map((c) => [c.title, c.also])).toEqual([['every machine', undefined]])
})
