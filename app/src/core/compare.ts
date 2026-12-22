// Stands in for Swift's localizedStandardCompare. Written out because Intl
// collation is not dependable in Hermes.

const CHUNKS = /\d+|\D+/g

function order(a: string | number, b: string | number): number {
  return a < b ? -1 : a > b ? 1 : 0
}

export function naturalCompare(a: string, b: string): number {
  const left: string[] = a.toLowerCase().match(CHUNKS) ?? []
  const right: string[] = b.toLowerCase().match(CHUNKS) ?? []
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const x = left[i] ?? ''
    const y = right[i] ?? ''
    let result: number
    if (/^\d/.test(x) && /^\d/.test(y)) {
      // By length then digits, so long numbers keep their precision.
      const p = x.replace(/^0+/, '')
      const q = y.replace(/^0+/, '')
      result = order(p.length, q.length) || order(p, q) || order(x.length, y.length)
    } else {
      result = order(x, y)
    }
    if (result !== 0) return result
  }
  // Equal but for case: lowercase first, as the system collation does.
  return order(left.length, right.length) || order(b, a)
}

export function sortByName<T extends { name: string }>(items: T[]): T[] {
  return items.sort((a, b) => naturalCompare(a.name, b.name))
}
