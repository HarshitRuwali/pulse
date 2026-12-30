// The contract every part of the app builds against. Core/ implements
// GrafanaAPI; Features/ only ever see this protocol and these models, so the
// views can be previewed and tested against PreviewGrafanaAPI.
//
// Nothing in the app names a host, address, datasource or token. Every one of
// them comes from Settings (entered on first launch) or is discovered at
// runtime from Grafana.

import Foundation

// MARK: - Settings

/// What the user entered on first launch. The token is NOT here: it lives in
/// the Keychain only (see TokenStore).
struct ConnectionSettings: Codable, Equatable, Sendable {
    /// Grafana root URL, e.g. what the user opens in Safari. No trailing slash.
    var baseURL: URL
    /// The Prometheus label that names a machine. The homelab uses "host";
    /// a stock node_exporter setup would use "instance".
    var hostLabel: String = "host"
    /// Datasource UIDs. Nil means "discover on connect".
    var prometheusUID: String?
    var lokiUID: String?
}

// MARK: - Models

struct DatasourceRef: Codable, Hashable, Sendable, Identifiable {
    var uid: String
    var name: String
    var type: String          // "prometheus", "loki", ...
    var id: String { uid }
}

/// One machine, discovered from node_uname_info (or `up`) by the host label.
struct HostSummary: Hashable, Sendable, Identifiable {
    var name: String          // value of the host label
    var isUp: Bool            // reports node_uname_info and max(up) by host != 0
    var cpuPercent: Double?   // 0...100
    var memoryPercent: Double?
    var rootDiskPercent: Double?
    var load1: Double?
    var uptimeSeconds: Double?
    var cpuCount: Int?
    var extraLabels: [String: String] = [:]   // e.g. role, os from node_uname_info
    /// Grafana no longer lists it; shown because this device saw it before (KnownHosts).
    var isRemembered: Bool = false
    var id: String { name }
}

struct TimePoint: Hashable, Sendable {
    var date: Date
    var value: Double
}

/// One line on a chart: a label set and its points.
struct Series: Hashable, Sendable, Identifiable {
    var name: String                 // legend text
    var labels: [String: String]
    var points: [TimePoint]
    var id: String { name + labels.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }.joined(separator: ",") }
}

/// A single value from an instant query.
struct Sample: Hashable, Sendable, Identifiable {
    var labels: [String: String]
    var value: Double
    var id: String { labels.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }.joined(separator: ",") }
}

enum AlertState: String, Codable, Sendable, CaseIterable {
    case firing, pending, normal, nodata = "nodata", error

    /// Counted on the Alerts tab badge: firing, or the rule cannot evaluate.
    var needsAttention: Bool {
        self == .firing || self == .error || self == .nodata
    }
}

struct AlertInstance: Hashable, Sendable, Identifiable {
    var name: String                 // alertname
    var state: AlertState
    var labels: [String: String]
    var annotations: [String: String] // summary, description, runbook_url ...
    var activeSince: Date?
    var value: String?
    var id: String { name + labels.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }.joined(separator: ",") }
}

struct DashboardRef: Hashable, Sendable, Identifiable {
    var uid: String
    var title: String
    var folder: String?
    var tags: [String]
    var id: String { uid }
}

enum PanelKind: String, Sendable {
    case timeseries, stat, gauge, bargauge, table, text, row, unsupported
}

struct PanelTarget: Hashable, Sendable {
    var refId: String
    var expr: String                 // PromQL or LogQL, variables NOT yet substituted
    var legendFormat: String?
    var datasourceUID: String?       // nil = dashboard/panel default
    var datasourceType: String?
}

struct Panel: Hashable, Sendable, Identifiable {
    var id: Int
    var title: String
    var kind: PanelKind
    var unit: String?                // Grafana unit id: "percent", "bytes", "s", "Bps", ...
    var decimals: Int?
    var min: Double?
    var max: Double?
    var thresholds: [Threshold]      // ascending; first has value nil (base)
    var targets: [PanelTarget]
    var text: String?                // for .text panels
    var rowTitle: String?            // title of the row this panel sits under
    /// Grafana's thresholds mode "percentage": values are percent of min...max.
    var thresholdsArePercent: Bool = false
}

extension Panel {
    /// Thresholds in data units. Percentage thresholds are placed between the
    /// panel's min and max, or the data's own range where those are unset.
    func absoluteThresholds(dataMin: Double?, dataMax: Double?) -> [Threshold] {
        guard thresholdsArePercent else { return thresholds }
        guard let low = min ?? dataMin, let high = max ?? dataMax, high > low else {
            // No range to scale against (one value, or a flat line): keep only the
            // base colour, as Grafana does.
            return thresholds.filter { $0.value == nil }
        }
        return thresholds.map { step in
            Threshold(value: step.value.map { low + (high - low) * $0 / 100 }, color: step.color)
        }
    }
}

struct Threshold: Hashable, Sendable {
    var value: Double?
    var color: String                // Grafana color name or #hex
}

struct TemplateVariable: Hashable, Sendable, Identifiable {
    var name: String
    var label: String?
    var query: String?               // e.g. label_values(node_uname_info, host)
    var options: [String]            // resolved values
    var current: [String]            // selected values; ["$__all"] means all
    var includeAll: Bool
    var multi: Bool
    var id: String { name }
}

struct Dashboard: Hashable, Sendable {
    var ref: DashboardRef
    var panels: [Panel]              // flattened, rows expanded, in layout order
    var variables: [TemplateVariable]
}

struct LogLine: Hashable, Sendable, Identifiable {
    var date: Date
    var line: String
    var labels: [String: String]
    var id: String { "\(date.timeIntervalSince1970)-\(line.hashValue)" }
}

// MARK: - Errors

enum GrafanaError: Error, LocalizedError, Equatable {
    case notConfigured
    case badURL
    case insecureHost              // plain http to a name ATS will not allow
    case unauthorized              // 401/403: wrong or under-privileged token
    case http(Int, String)
    case decoding(String)
    case query(String)             // Prometheus/Loki returned status "error"
    case transport(String)
    case datasourceMissing         // the saved datasource UID is gone from Grafana

    var errorDescription: String? {
        switch self {
        case .notConfigured: return "Not connected. Add your Grafana address and token in Settings."
        case .badURL: return "That Grafana address is not a valid URL."
        case .insecureHost:
            return "iOS allows plain http only to IP addresses, single-word names and .local names. Use https for this address."
        case .unauthorized: return "Grafana refused the token. Check it exists and has the Viewer role."
        case let .http(code, body): return "Grafana answered HTTP \(code). \(body.prefix(200))"
        case let .decoding(what): return "Could not read Grafana's answer: \(what)"
        case let .query(msg): return "Query failed: \(msg)"
        case let .transport(msg): return msg
        case .datasourceMissing:
            return "The datasource in use is no longer in Grafana. Choose another in Settings."
        }
    }
}

// MARK: - API

/// Everything the views may ask of Grafana. Read-only by design: there is no
/// method that changes state, and the token should hold the Viewer role only.
protocol GrafanaAPI: Sendable {
    /// GET /api/health and an authenticated call; returns the Grafana version.
    func checkConnection() async throws -> String
    /// Prometheus and Loki datasources the token can query.
    func discoverDatasources() async throws -> [DatasourceRef]

    func hosts() async throws -> [HostSummary]

    func promInstant(_ query: String, at: Date?) async throws -> [Sample]
    func promRange(_ query: String, start: Date, end: Date, step: TimeInterval) async throws -> [Series]
    /// label_values(metric, label) style lookup, for dashboard variables.
    func promLabelValues(label: String, match: String?) async throws -> [String]

    func lokiRange(_ query: String, start: Date, end: Date, limit: Int) async throws -> [LogLine]

    func alerts() async throws -> [AlertInstance]

    func searchDashboards(query: String?) async throws -> [DashboardRef]
    func dashboard(uid: String) async throws -> Dashboard
}
