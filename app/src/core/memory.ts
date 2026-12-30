// Memory use from node_exporter. FreeBSD (OPNsense, pfSense) has no MemAvailable
// and names everything differently, so its free and reclaimable pages are added up.

/** Percent used. `selector` is the inside of the braces, `by` a label to group on. */
export function memoryPercent({ selector = '', by }: { selector?: string; by?: string }): string {
  const sum = (metrics: string[]) =>
    `sum${by === undefined ? '' : ` by (${by})`} (${metrics.map((m) => `node_memory_${m}${selector === '' ? '' : `{${selector}}`}`).join(' + ')})`
  const available = `(${sum(['MemAvailable_bytes'])} or ${sum(['free_bytes', 'inactive_bytes', 'cache_bytes'])})`
  const total = `(${sum(['MemTotal_bytes'])} or ${sum(['size_bytes'])})`
  return `100 * (1 - ${available} / ${total})`
}
