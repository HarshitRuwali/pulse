import Foundation

/// Made-up data for previews. Values are fixed; timestamps follow the clock.
struct PreviewGrafanaAPI: GrafanaAPI {
    private static let hostNames: [String] = ["host-a", "host-b", "nas", "pi-1"]
    private static let upHostNames: [String] = ["host-a", "host-b", "nas"]

    func checkConnection() async throws -> String { "11.0.0" }

    func discoverDatasources() async throws -> [DatasourceRef] {
        [
            DatasourceRef(uid: "preview-prom", name: "Metrics", type: "prometheus"),
            DatasourceRef(uid: "preview-loki", name: "Logs", type: "loki"),
        ]
    }

    func hosts() async throws -> [HostSummary] {
        [
            HostSummary(name: "host-a", isUp: true, cpuPercent: 23.4, memoryPercent: 61.2,
                        rootDiskPercent: 48.0, load1: 0.82, uptimeSeconds: 1_036_800, cpuCount: 8,
                        extraLabels: ["os": "linux", "role": "compute"]),
            HostSummary(name: "host-b", isUp: true, cpuPercent: 87.9, memoryPercent: 92.5,
                        rootDiskPercent: 71.3, load1: 6.4, uptimeSeconds: 93_600, cpuCount: 4,
                        extraLabels: ["os": "linux", "role": "web"]),
            HostSummary(name: "nas", isUp: true, cpuPercent: 6.1, memoryPercent: 34.0,
                        rootDiskPercent: 89.6, load1: 0.15, uptimeSeconds: 5_270_400, cpuCount: 4,
                        extraLabels: ["os": "linux", "role": "storage"]),
            HostSummary(name: "pi-1", isUp: false, cpuPercent: nil, memoryPercent: nil,
                        rootDiskPercent: nil, load1: nil, uptimeSeconds: nil, cpuCount: nil,
                        extraLabels: ["os": "linux"]),
        ]
    }

    func promInstant(_ query: String, at: Date?) async throws -> [Sample] {
        let names: [String] = matchingHosts(query)
        return names.enumerated().map { index, name in
            Sample(labels: ["host": name], value: value(for: query, series: index, point: 59))
        }
    }

    func promRange(_ query: String, start: Date, end: Date, step: TimeInterval) async throws -> [Series] {
        let names: [String] = matchingHosts(query)
        let count: Int = 60
        let spacing: TimeInterval = end.timeIntervalSince(start) / Double(count - 1)
        return names.enumerated().map { index, name in
            let points: [TimePoint] = (0..<count).map { (i: Int) -> TimePoint in
                TimePoint(date: start.addingTimeInterval(Double(i) * spacing),
                          value: value(for: query, series: index, point: i))
            }
            return Series(name: name, labels: ["host": name], points: points)
        }
    }

    func promLabelValues(label: String, match: String?) async throws -> [String] {
        if label == "host" || label == "instance" {
            return PreviewGrafanaAPI.hostNames
        }
        return ["value-a", "value-b"]
    }

    func lokiRange(_ query: String, start: Date, end: Date, limit: Int) async throws -> [LogLine] {
        let messages: [String] = [
            "level=info msg=\"service started\"",
            "level=info msg=\"request served\" status=200",
            "level=warn msg=\"disk usage high\" mount=/",
            "level=error msg=\"connection refused\" peer=192.0.2.10",
            "level=info msg=\"backup finished\"",
        ]
        let count: Int = max(0, min(limit, 30))
        return (0..<count).map { (i: Int) -> LogLine in
            LogLine(date: end.addingTimeInterval(Double(-i) * 45),
                    line: messages[i % messages.count],
                    labels: ["host": "host-a", "job": "system"])
        }
    }

    func alerts() async throws -> [AlertInstance] {
        [
            AlertInstance(name: "Host down", state: .firing,
                          labels: ["alertname": "Host down", "host": "pi-1", "severity": "critical"],
                          annotations: ["summary": "pi-1 has stopped reporting"],
                          activeSince: Date().addingTimeInterval(-1800), value: nil),
            AlertInstance(name: "Disk almost full", state: .pending,
                          labels: ["alertname": "Disk almost full", "host": "nas", "severity": "warning"],
                          annotations: ["summary": "Root disk on nas is above 85%",
                                        "description": "Free some space or grow the volume."],
                          activeSince: Date().addingTimeInterval(-240), value: "89.6"),
        ]
    }

    func searchDashboards(query: String?) async throws -> [DashboardRef] {
        let all: [DashboardRef] = [
            DashboardRef(uid: "preview-fleet", title: "Fleet overview", folder: "Infrastructure", tags: ["nodes"]),
            DashboardRef(uid: "preview-storage", title: "Storage", folder: nil, tags: ["disk"]),
        ]
        guard let text = query, !text.isEmpty else { return all }
        return all.filter { $0.title.localizedCaseInsensitiveContains(text) }
    }

    func dashboard(uid: String) async throws -> Dashboard {
        let refs: [DashboardRef] = try await searchDashboards(query: nil)
        guard let ref = refs.first(where: { $0.uid == uid }) else {
            throw GrafanaError.http(404, "Dashboard not found")
        }
        let steps: [Threshold] = [
            Threshold(value: nil, color: "green"),
            Threshold(value: 70, color: "yellow"),
            Threshold(value: 90, color: "red"),
        ]
        let selector: String = "{host=~\"$host\"}"
        let panels: [Panel] = [
            panel(1, "About", .text, unit: nil, steps: [], expr: nil,
                  text: "**Preview** dashboard with made-up data.", row: nil),
            panel(2, "CPU", .stat, unit: "percent", steps: steps,
                  expr: "node_cpu_percent" + selector, text: nil, row: "Now"),
            panel(3, "Memory", .gauge, unit: "percent", steps: steps,
                  expr: "node_memory_percent" + selector, text: nil, row: "Now"),
            panel(4, "Root disk", .bargauge, unit: "percent", steps: steps,
                  expr: "node_disk_percent" + selector, text: nil, row: "Now"),
            panel(5, "Load", .timeseries, unit: "short", steps: [],
                  expr: "node_load1" + selector, text: nil, row: "History"),
            panel(6, "Network", .timeseries, unit: "Bps", steps: [],
                  expr: "rate(node_network_receive_bytes_total" + selector + "[$__rate_interval])",
                  text: nil, row: "History"),
            panel(7, "Uptime", .table, unit: "s", steps: [],
                  expr: "node_uptime_seconds" + selector, text: nil, row: "History"),
            panel(8, "Heatmap", .unsupported, unit: nil, steps: [], expr: nil, text: nil, row: "History"),
        ]
        let variables: [TemplateVariable] = [
            TemplateVariable(name: "host", label: "Host", query: "label_values(node_uname_info, host)",
                             options: [], current: ["$__all"], includeAll: true, multi: true),
        ]
        return Dashboard(ref: ref, panels: panels, variables: variables)
    }

    private func panel(_ id: Int, _ title: String, _ kind: PanelKind, unit: String?,
                       steps: [Threshold], expr: String?, text: String?, row: String?) -> Panel {
        var targets: [PanelTarget] = []
        if let query = expr {
            targets.append(PanelTarget(refId: "A", expr: query, legendFormat: "{{host}}",
                                       datasourceUID: nil, datasourceType: "prometheus"))
        }
        return Panel(id: id, title: title, kind: kind, unit: unit, decimals: nil, min: nil, max: nil,
                     thresholds: steps, targets: targets, text: text, rowTitle: row)
    }

    /// The hosts a query names, or every host that is up.
    private func matchingHosts(_ query: String) -> [String] {
        let named: [String] = PreviewGrafanaAPI.hostNames.filter { query.contains("\"\($0)\"") }
        return named.isEmpty ? PreviewGrafanaAPI.upHostNames : named
    }

    private func value(for query: String, series: Int, point: Int) -> Double {
        let wave: Double = sin(Double(point) / 6.0 + Double(series) * 1.7)
        if query.contains("network") {
            return 2_000_000 + Double(series) * 500_000 + wave * 900_000
        }
        if query.contains("load") {
            return 1.2 + Double(series) * 0.8 + wave * 0.5
        }
        if query.contains("uptime") || query.contains("boot_time") {
            return 90_000 + Double(series) * 400_000
        }
        return 30 + Double(series) * 18 + wave * 12
    }
}
