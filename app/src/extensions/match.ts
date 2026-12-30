import type { Resource } from './types'

// Acting on the wrong machine is the worst failure here, so every doubt ends in
// no match rather than a guess.

const normal = (name: string) => name.trim().toLowerCase().replace(/\.$/, '')

interface Named { resource: Resource; name: string }
interface Index { byName: Map<string, Resource[]>; byLabel: Map<string, Named[]> }
// Fleet looks up every host each time it is drawn, so the names are read once per list.
// A list is never changed after it was read; a new answer is a new list.
const indexes = new WeakMap<readonly Resource[], Index>()

function indexOf(resources: readonly Resource[]): Index {
  const known = indexes.get(resources)
  if (known) return known
  const index: Index = { byName: new Map(), byLabel: new Map() }
  const add = <T>(map: Map<string, T[]>, key: string, item: T) => {
    const list = map.get(key)
    if (list) list.push(item)
    else map.set(key, [item])
  }
  for (const resource of resources) {
    const name = normal(resource.name)
    add(index.byName, name, resource)
    const label = firstLabel(name)
    if (label !== undefined) add(index.byLabel, label, { resource, name })
  }
  indexes.set(resources, index)
  return index
}

/**
 * `overrides` maps a host name to a resource id chosen by hand. An empty string
 * or null means the host has no resource.
 */
export function matchResource(
  hostName: string,
  resources: readonly Resource[],
  overrides: Readonly<Record<string, string | null>>,
): Resource | undefined {
  if (Object.prototype.hasOwnProperty.call(overrides, hostName)) {
    return only(resources.filter((r) => r.id === overrides[hostName]))
  }
  const host = normal(hostName)
  if (host === '') return undefined
  const { byName, byLabel } = indexOf(resources)
  const exact = byName.get(host)
  if (exact) return only(exact)

  const label = firstLabel(host)
  if (label === undefined) return undefined
  // Two full names in different domains are different machines.
  return only((byLabel.get(label) ?? []).filter(({ name }) => !host.includes('.') || !name.includes('.')).map(({ resource }) => resource))
}

/** Whether two names mean the same machine, by the same rules. */
export function isSameName(a: string, b: string): boolean {
  const [x, y] = [normal(a), normal(b)]
  if (x === '' || y === '') return false
  if (x === y) return true
  const label = firstLabel(x)
  return (!x.includes('.') || !y.includes('.')) && label !== undefined && label === firstLabel(y)
}

function only(found: Resource[]): Resource | undefined {
  return found.length === 1 ? found[0] : undefined
}

// The first part of an IP address names nothing.
function firstLabel(name: string): string | undefined {
  if (/^[0-9.]+(:[0-9]+)?$/.test(name) || name.includes(':')) return undefined
  return name.split('.')[0] || undefined
}
