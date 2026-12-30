import { expect, test } from 'bun:test'
import { proxmox } from '../../src/extensions/proxmox'
import { chartsOf, factsOf, snapshotsOf } from '../../src/extensions/proxmox/insight'
import type { Resource } from '../../src/extensions/types'

const subject = { id: 'node-a/qemu/100', name: 'a' } as Resource
const open = (answer: (path: string) => { status: number; data?: unknown }) => proxmox.open(
  { baseURL: 'https://proxmox.example.com', tokenId: 'a@pve!b', tokenSecret: '1-2' },
  async ({ url }) => { const { status, data } = answer(url); return { status, body: JSON.stringify({ data }) } })

test('charts skip moments without values, and charts without any', () => {
  const rows = [{ time: 120, cpu: 0.5, mem: 1, maxmem: 4 }, { time: 60, cpu: 0.25, mem: 1, maxmem: 0 }, { time: 180 }, null, 'x']
  const { charts, from, to } = chartsOf(rows)
  // The time covers the empty end too, so a guest that went off does not seem to run until now.
  expect([from, to]).toEqual([60_000, 180_000])
  expect(charts.map((c) => c.title)).toEqual(['CPU'])
  expect(charts[0]?.series[0]?.points).toEqual([{ date: 60_000, value: 25 }, { date: 120_000, value: 50 }])
  for (const odd of [undefined, null, {}, 'x', [1]]) expect(chartsOf(odd).charts).toEqual([])
})
test('facts from a VM and a container', () => {
  expect(factsOf({ ostype: 'l26', cores: 2, sockets: 2, memory: 'current=2048', onboot: 1, scsi10: 'a:x,size=1T', scsi2: 'nas:x,size=8G', ide2: 'none,media=cdrom', net0: 'virtio=02:00:00:00:00:01,bridge=vmbr1,tag=5' })).toEqual([
    ['system', 'Linux'], ['cores', '4'], ['memory', '2 GB'], ['disk scsi2', '8GB on nas'], ['disk scsi10', '1TB on a'], ['network net0', 'vmbr1 · vlan 5'], ['starts with its server', 'yes'],
  ])
  expect(factsOf({ ostype: 'debian', memory: 512, rootfs: 'local:x,size=4G', net0: 'name=eth0,bridge=vmbr0,ip=dhcp' })).toEqual([
    ['system', 'debian'], ['memory', '512 MB'], ['disk rootfs', '4GB on local'], ['network net0', 'vmbr0 · dhcp'], ['starts with its server', 'no'],
  ])
  for (const odd of [undefined, null, [], 'x']) expect(factsOf(odd)).toEqual([])
})
test('snapshots newest first, without the running state', () => {
  expect(snapshotsOf([{ name: 'old', snaptime: 1 }, { name: 'current' }, { name: 'new', snaptime: 2 }, {}, null])).toEqual([{ name: 'new', at: 2000 }, { name: 'old', at: 1000 }])
})
test('one part that fails does not hide the others; all failing is an error', async () => {
  const some = await open((url) => (url.endsWith('/config') ? { status: 403 } : { status: 200, data: [] })).inspect?.(subject)
  expect(some?.problems).toEqual(['Its hardware could not be read.'])
  expect(open(() => ({ status: 401 })).inspect?.(subject)).rejects.toThrow('rejected the API token')
})
