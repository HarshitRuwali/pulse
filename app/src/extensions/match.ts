import type { Resource } from './types'

// Acting on the wrong machine is the worst failure here, so every doubt ends in
// no match rather than a guess.

const normal = (name: string) => name.trim().toLowerCase().replace(/\.$/, '')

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
  const exact = resources.filter((r) => normal(r.name) === host)
  if (exact.length > 0) return only(exact)

  const label = firstLabel(host)
  if (label === undefined) return undefined
  return only(resources.filter((r) => {
    const name = normal(r.name)
    // Two full names in different domains are different machines.
    return (!host.includes('.') || !name.includes('.')) && firstLabel(name) === label
  }))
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
