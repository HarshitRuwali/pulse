// Formats numbers the way Grafana unit ids describe them.

export function format(value: number, unit?: string, decimals?: number): string {
  if (!Number.isFinite(value)) return '-'
  switch (unit ?? 'none') {
    case 'percent': return `${number(value, decimals)}%`
    case 'percentunit': return `${number(value * 100, decimals)}%`
    case 'bytes': return scaled(value, 1024, ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'], decimals)
    case 'decbytes': return scaled(value, 1000, ['B', 'kB', 'MB', 'GB', 'TB', 'PB'], decimals)
    case 'Bps': return scaled(value, 1000, ['B/s', 'kB/s', 'MB/s', 'GB/s', 'TB/s', 'PB/s'], decimals)
    case 'binBps': return scaled(value, 1024, ['B/s', 'KiB/s', 'MiB/s', 'GiB/s', 'TiB/s', 'PiB/s'], decimals)
    case 'bps': return scaled(value, 1000, ['b/s', 'kb/s', 'Mb/s', 'Gb/s', 'Tb/s', 'Pb/s'], decimals)
    case 's':
    case 'dtdurations': return duration(value, decimals)
    case 'ms': return Math.abs(value) < 1000 ? `${number(value, decimals)}ms` : duration(value / 1000, decimals)
    case 'celsius': return `${number(value, decimals)}\u00B0C`
    case 'rotrpm': return `${number(value, decimals)} rpm`
    case 'short': return scaled(value, 1000, ['', 'K', 'M', 'B', 'T'], decimals, false)
    default: return number(value, decimals)
  }
}

/** toFixed with printf's rounding: an exact half goes to the even digit. */
function fixed(value: number, places: number): string {
  const text = value.toFixed(places)
  // A value is exactly halfway only when this product is an odd integer.
  if (Math.abs((value * 2 ** (places + 1)) % 2) !== 1) return text
  const last = Number(text.slice(-1))
  return last % 2 === 1 ? text.slice(0, -1) + String(last - 1) : text
}

/** Without explicit decimals: one below 100, none above, and no trailing ".0". */
function number(value: number, decimals: number | undefined): string {
  const places = Math.min(Math.max(Math.trunc(decimals ?? (Math.abs(value) < 100 ? 1 : 0)), 0), 10)
  let text = fixed(value, places)
  if (decimals === undefined && text.endsWith('.0')) text = text.slice(0, -2)
  return text === '-0' ? '0' : text
}

function scaled(
  value: number, base: number, suffixes: string[], decimals: number | undefined, space = true,
): string {
  let amount = value
  let index = 0
  while (Math.abs(amount) >= base && index < suffixes.length - 1) {
    amount /= base
    index += 1
  }
  const suffix = suffixes[index] ?? ''
  return number(amount, decimals) + (space && suffix !== '' ? ' ' : '') + suffix
}

function duration(seconds: number, decimals: number | undefined): string {
  const sign = seconds < 0 ? '-' : ''
  const size = Math.abs(seconds)
  if (size === 0) return '0s'
  if (size < 1) return `${sign}${number(size * 1000, decimals)}ms`
  if (size < 60) return `${sign}${number(size, decimals)}s`
  // Capped as in the Swift app, well inside exact integer range.
  const total = Math.trunc(Math.min(size, 1e15))
  if (total >= 86400) return `${sign}${Math.trunc(total / 86400)}d ${Math.trunc((total % 86400) / 3600)}h`
  if (total >= 3600) return `${sign}${Math.trunc(total / 3600)}h ${Math.trunc((total % 3600) / 60)}m`
  return `${sign}${Math.trunc(total / 60)}m`
}
