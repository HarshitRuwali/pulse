export type GrafanaErrorKind =
  | 'notConfigured' | 'badURL' | 'insecureHost' | 'unauthorized' | 'http'
  | 'decoding' | 'query' | 'transport' | 'datasourceMissing'

function describe(kind: GrafanaErrorKind, detail: string, status: number | undefined): string {
  switch (kind) {
    case 'notConfigured': return 'Not connected. Add your Grafana address and token in Settings.'
    case 'badURL': return 'That Grafana address is not a valid URL.'
    case 'insecureHost':
      return 'iOS allows plain http only to IP addresses, single-word names and .local names. Use https for this address.'
    case 'unauthorized': return 'Grafana refused the token. Check it exists and has the Viewer role.'
    // By code point, so a cut never leaves half a surrogate pair.
    case 'http': return `Grafana answered HTTP ${status ?? 0}. ${Array.from(detail).slice(0, 200).join('')}`
    case 'decoding': return `Could not read Grafana's answer: ${detail}`
    case 'query': return `Query failed: ${detail}`
    case 'transport': return detail
    case 'datasourceMissing':
      return 'The datasource in use is no longer in Grafana. Choose another in Settings.'
  }
}

export class GrafanaError extends Error {
  override readonly name = 'GrafanaError'
  readonly kind: GrafanaErrorKind
  /** The body for http, the message for decoding, query and transport. */
  readonly detail: string
  readonly status: number | undefined

  constructor(kind: GrafanaErrorKind, detail = '', status?: number) {
    super(describe(kind, detail, status))
    this.kind = kind
    this.detail = detail
    this.status = status
  }
}
