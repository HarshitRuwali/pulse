// Turns what Proxmox says about one guest into charts and facts. All of it is untrusted.

import type { Series } from '../../core/types'
import type { Insight } from '../types'

type Entry = Record<string, unknown>
const isEntry = (value: unknown): value is Entry => typeof value === 'object' && value !== null && !Array.isArray(value)
const short = (text: string) => (text.length > 80 ? `${text.slice(0, 79)}…` : text)

function line(rows: Entry[], name: string, read: (row: Entry) => unknown): Series {
  const points = rows.flatMap((row) => {
    const value = read(row)
    return typeof row['time'] === 'number' && typeof value === 'number' && Number.isFinite(value) ? [{ date: row['time'] * 1000, value }] : []
  })
  return { name, labels: {}, points: points.sort((a, b) => a.date - b.date) }
}

export function chartsOf(history: unknown): Pick<Insight, 'charts' | 'from' | 'to'> {
  const rows = Array.isArray(history) ? history.filter(isEntry) : []
  const number = (key: string) => (row: Entry) => row[key]
  // Every row counts for the time, also the empty ones of a guest that is off.
  const times = rows.flatMap(({ time }) => (typeof time === 'number' && Number.isFinite(time) ? [time * 1000] : []))
  const charts = [
    { title: 'CPU', unit: 'percent', series: [line(rows, 'CPU', ({ cpu }) => (typeof cpu === 'number' ? cpu * 100 : undefined))] },
    {
      title: 'Memory', unit: 'percent',
      series: [line(rows, 'Memory', ({ mem, maxmem }) => (typeof mem === 'number' && typeof maxmem === 'number' && maxmem > 0 ? (mem / maxmem) * 100 : undefined))],
    },
    { title: 'Network', unit: 'Bps', series: [line(rows, 'in', number('netin')), line(rows, 'out', number('netout'))] },
    { title: 'Disk', unit: 'Bps', series: [line(rows, 'read', number('diskread')), line(rows, 'write', number('diskwrite'))] },
  ].map((chart) => ({ ...chart, series: chart.series.filter((s) => s.points.length > 1) })).filter((chart) => chart.series.length > 0)
  return { charts, from: Math.min(...times), to: Math.max(...times) }
}

const SYSTEMS: Record<string, string> = { l26: 'Linux', l24: 'Linux 2.4', win11: 'Windows 11', win10: 'Windows 10', other: 'Other' }
const DISK = /^(?:(?:scsi|virtio|sata|ide|mp)\d+|rootfs)$/
const byNumber = ([a]: [string, unknown], [b]: [string, unknown]) => a.localeCompare(b, 'en', { numeric: true })

/** "local:vm-1-disk-0,size=8G" as { '': "local:vm-1-disk-0", size: "8G" }. */
function options(value: string): Map<string, string> {
  return new Map(value.split(',').map((part) => {
    const at = part.indexOf('=')
    return at < 0 ? ['', part] : [part.slice(0, at), part.slice(at + 1)]
  }))
}

export function factsOf(config: unknown): Insight['facts'] {
  if (!isEntry(config)) return []
  const facts: Insight['facts'] = []
  const add = (name: string, value: string | undefined) => { if (value) facts.push([name, short(value)]) }
  const system = config['ostype']
  if (typeof system === 'string') add('system', SYSTEMS[system] ?? system)
  const cores = Number(config['cores'] ?? NaN) * Number(config['sockets'] ?? 1)
  if (Number.isFinite(cores)) add('cores', String(cores))
  // Newer versions write "current=2048" when the amount may change.
  const memory = Number(/\d+/.exec(String(config['memory'] ?? ''))?.[0] ?? NaN)
  if (Number.isFinite(memory)) add('memory', memory >= 1024 ? `${Number((memory / 1024).toFixed(1))} GB` : `${memory} MB`)
  const entries = Object.entries(config).filter((e): e is [string, string] => typeof e[1] === 'string').sort(byNumber)
  for (const [key, value] of entries.filter(([key]) => DISK.test(key))) {
    const disk = options(value)
    if (disk.get('media') === 'cdrom' || !disk.get('size')) continue
    add(`disk ${key}`, `${disk.get('size')}B on ${(disk.get('') ?? disk.get('file') ?? disk.get('volume') ?? '').split(':')[0] || 'unknown storage'}`)
  }
  for (const [key, value] of entries.filter(([key]) => /^net\d+$/.test(key))) {
    const net = options(value)
    const vlan = net.get('tag')
    add(`network ${key}`, [net.get('bridge'), vlan ? `vlan ${vlan}` : undefined, net.get('ip')].filter(Boolean).join(' · '))
  }
  add('starts with its server', Number(config['onboot'] ?? 0) === 1 ? 'yes' : 'no')
  return facts
}

/** Newest first. "current" is the running state, not a snapshot. */
export function snapshotsOf(list: unknown): Insight['snapshots'] {
  return (Array.isArray(list) ? list.filter(isEntry) : [])
    .flatMap(({ name, snaptime }) => (typeof name === 'string' && name !== 'current'
      ? [{ name: short(name), ...(typeof snaptime === 'number' ? { at: snaptime * 1000 } : {}) }] : []))
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
}
