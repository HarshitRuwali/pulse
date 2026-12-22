import { expect, test } from 'bun:test'
import type { Transport } from '../../src/core/http'
import { proxmox } from '../../src/extensions/proxmox'

const guest = (vmid: number, more: object = {}) => ({ node: 'node-a', type: 'qemu', vmid, name: `g${vmid}`, status: 'running', ...more })
/** Names of the guests that get buttons, for one answer about the token's permissions. */
async function controllable(permissions: unknown, status = 200): Promise<string[]> {
  const transport: Transport = async ({ url }) => (url.endsWith('/access/permissions')
    ? { status, body: JSON.stringify({ data: permissions }) }
    : { status: 200, body: JSON.stringify({ data: [guest(100), guest(101)] }) })
  const session = proxmox.open({ baseURL: 'https://proxmox.example.com', tokenId: 'a@pve!b', tokenSecret: '1-2' }, transport)
  const list = await session.resources()
  expect(list.map((r) => r.isViewOnly)).toEqual(list.map((r) => session.actions(r).length === 0))
  return list.filter((r) => !r.isViewOnly).map((r) => r.name)
}
const look = { 'VM.Audit': 1 }
const control = { 'VM.Audit': 1, 'VM.PowerMgmt': 1 }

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
