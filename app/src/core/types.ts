// The contract every part of the app builds against. The core implements it;
// screens only see these types. Nothing here names a host, address,
// datasource or token: they come from Settings or are discovered at run time.
// All dates are epoch milliseconds.

export interface ConnectionSettings {
  /** Grafana root URL, no trailing slash. The token is not here: it is a secret. */
  baseURL: string
  /** The Prometheus label that names a machine. */
  hostLabel: string
  prometheusUID?: string
  lokiUID?: string
}

export interface DatasourceRef { uid: string; name: string; type: string }

export interface HostSummary {
  name: string
  /** Reports node_uname_info, and its `up` series are not all 0. */
  isUp: boolean
  cpuPercent?: number
  memoryPercent?: number
  rootDiskPercent?: number
  load1?: number
  uptimeSeconds?: number
  cpuCount?: number
  extraLabels: Record<string, string>
  /** Grafana no longer lists it; shown because this device saw it before. */
  isRemembered: boolean
}

export interface TimePoint { date: number; value: number }
export interface Series { name: string; labels: Record<string, string>; points: TimePoint[] }
export interface Sample { labels: Record<string, string>; value: number }

export type AlertState = 'firing' | 'pending' | 'normal' | 'nodata' | 'error'
export interface SilenceMatcher { name: string; value: string; isRegex: boolean }

export interface Silence {
  id: string
  matchers: SilenceMatcher[]
  startsAt: number
  endsAt: number
  comment: string
  createdBy: string
}

export interface AlertInstance {
  /** Unique within one answer. */
  id: string
  name: string
  state: AlertState
  labels: Record<string, string>
  annotations: Record<string, string>
  activeSince?: number
  value?: string
}

export interface DashboardRef { uid: string; title: string; folder?: string; tags: string[] }
export type PanelKind =
  | 'timeseries' | 'stat' | 'gauge' | 'bargauge' | 'table' | 'text' | 'row' | 'unsupported'
export interface PanelTarget {
  refId: string
  /** PromQL or LogQL, variables not yet substituted. */
  expr: string
  legendFormat?: string
  /** Undefined means the dashboard or panel default. */
  datasourceUID?: string
  datasourceType?: string
}
/** `value` undefined is the base step. */
export interface Threshold { value?: number; color: string }
export interface Panel {
  id: number
  title: string
  kind: PanelKind
  unit?: string
  decimals?: number
  min?: number
  max?: number
  thresholds: Threshold[]
  /** Threshold values are percent of min...max. */
  thresholdsArePercent: boolean
  targets: PanelTarget[]
  text?: string
  rowTitle?: string
}
export interface TemplateVariable {
  name: string
  label?: string
  query?: string
  options: string[]
  /** ['$__all'] means all. */
  current: string[]
  includeAll: boolean
  multi: boolean
}
/** Panels are flattened, rows expanded, in layout order. */
export interface Dashboard { ref: DashboardRef; panels: Panel[]; variables: TemplateVariable[] }
export interface LogLine { date: number; line: string; labels: Record<string, string> }

/** Read-only by design: no method changes state. Every call can be aborted. */
export interface GrafanaAPI {
  /** Proves the address and the token; resolves to the Grafana version. */
  checkConnection(signal?: AbortSignal): Promise<string>
  discoverDatasources(signal?: AbortSignal): Promise<DatasourceRef[]>
  hosts(signal?: AbortSignal): Promise<HostSummary[]>
  promInstant(query: string, at?: number, signal?: AbortSignal): Promise<Sample[]>
  promRange(query: string, start: number, end: number, stepSeconds: number, signal?: AbortSignal): Promise<Series[]>
  promLabelValues(label: string, match?: string, signal?: AbortSignal): Promise<string[]>
  lokiRange(query: string, start: number, end: number, limit: number, signal?: AbortSignal): Promise<LogLine[]>
  alerts(signal?: AbortSignal): Promise<AlertInstance[]>
  /** All live silences. A Viewer token cannot silence: these need Editor. */
  silences(signal?: AbortSignal): Promise<Silence[]>
  silence(alert: AlertInstance, endsAt: number, signal?: AbortSignal): Promise<Silence>
  unsilence(id: string, signal?: AbortSignal): Promise<void>
  searchDashboards(query?: string, signal?: AbortSignal): Promise<DashboardRef[]>
  dashboard(uid: string, signal?: AbortSignal): Promise<Dashboard>
}
