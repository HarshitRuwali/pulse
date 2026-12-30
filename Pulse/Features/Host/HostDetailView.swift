import SwiftUI

/// One machine: matching alerts, current values and charts over a range.
struct HostDetailView: View {
    @Environment(AppModel.self) private var model

    @State private var host: HostSummary
    @State private var alerts: [AlertInstance] = []
    @State private var summaryError: Error? = nil
    @State private var range: TimeRange = .hour1
    /// Bumped to make every chart card reload.
    @State private var reloadToken: Int = 0

    init(host: HostSummary) {
        self._host = State(initialValue: host)
    }

    private var hostLabel: String {
        model.settings?.hostLabel ?? "host"
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if let summaryError {
                    ErrorBanner(summaryError, retry: { reloadToken += 1 })
                }
                if !alerts.isEmpty {
                    HostAlerts(alerts: alerts)
                }
                StatGrid(host: host)
                TimeRangePicker(selection: $range)
                charts
            }
            .padding()
        }
        .navigationTitle(host.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                NavigationLink("Logs") {
                    LogsView(query: "{\(hostLabel)=\(GrafanaClient.promString(host.name))}", title: host.name)
                }
            }
        }
        .refreshable {
            reloadToken += 1
            await loadSummary()
        }
        .task(id: reloadToken) { await loadSummary() }
        .task { await refreshLoop() }
    }

    private var charts: some View {
        // Each card loads on its own, so they run in parallel and fail separately.
        let selector: String = "\(hostLabel)=\(GrafanaClient.promString(host.name))"
        return VStack(spacing: 16) {
            ForEach(HostChart.all(selector: selector, step: range.step)) { chart in
                ChartCard(chart: chart, range: range, reloadToken: reloadToken)
            }
        }
    }

    private func refreshLoop() async {
        while !Task.isCancelled {
            let interval: TimeInterval = max(model.refreshInterval, 5)
            do {
                try await Task.sleep(for: .seconds(interval))
            } catch {
                return
            }
            reloadToken += 1
        }
    }

    private func loadSummary() async {
        let api: any GrafanaAPI = model.api
        let label: String = hostLabel
        let name: String = host.name
        async let matching: [AlertInstance]? = Self.matchingAlerts(api, label: label, host: name)
        do {
            let all: [HostSummary] = try await api.hosts()
            if let fresh = all.first(where: { $0.name == name }) {
                host = fresh
            }
            summaryError = nil
        } catch {
            if !Task.isCancelled {
                summaryError = error
            }
        }
        // Keep the last known alerts when they cannot be read.
        if let found = await matching, !Task.isCancelled {
            alerts = found
        }
    }

    private static func matchingAlerts(_ api: any GrafanaAPI, label: String, host: String) async -> [AlertInstance]? {
        do {
            let all: [AlertInstance] = try await api.alerts()
            return all
                .filter { $0.labels[label] == host && ($0.state != .normal) }
                .sorted { lhs, rhs in
                    let lhsFiring: Bool = lhs.state == .firing
                    let rhsFiring: Bool = rhs.state == .firing
                    if lhsFiring != rhsFiring { return lhsFiring }
                    return lhs.name < rhs.name
                }
        } catch {
            return nil
        }
    }
}

// MARK: - Chart definitions

private struct HostQuery: Hashable, Sendable {
    let expr: String
    let name: String
}

private struct HostChart: Identifiable, Hashable, Sendable {
    let title: String
    let unit: String
    let queries: [HostQuery]
    var id: String { title }

    /// `selector` is the inside of the braces, e.g. label="value". Rates use a
    /// window of at least one step, so long ranges do not skip the samples between steps.
    static func all(selector sel: String, step: TimeInterval) -> [HostChart] {
        let window: String = "\(Swift.max(300, Int(step.rounded(.up))))s"
        let cpu: String = "100 * (1 - avg(rate(node_cpu_seconds_total{mode=\"idle\",\(sel)}[\(window)])))"
        let memory: String = "100 * (1 - (node_memory_MemAvailable_bytes{\(sel)} / node_memory_MemTotal_bytes{\(sel)}))"
        let diskSelector: String = "mountpoint=\"/\",fstype!~\"tmpfs|overlay\",\(sel)"
        let disk: String = "100 * (1 - (node_filesystem_avail_bytes{\(diskSelector)} / node_filesystem_size_bytes{\(diskSelector)}))"
        // Count physical links only. Bridges, taps and firewall links repeat the
        // traffic of the NIC or VM behind them; bonds and VLANs (name.vlan)
        // repeat their member links; tunnels repeat traffic sent over the NIC.
        let virtual: [String] = [
            "lo", "veth.*", "docker.*", "br-.*", "vmbr.*", "tap.*", "fwbr.*", "fwpr.*", "fwln.*",
            "virbr.*", "vnet.*", "cali.*", "flannel.*", "cni.*", "bond.*", "vlan.*", ".+[.].+",
            "tailscale.*", "wg.*", "br[0-9]+", "lxcbr.*", "lxdbr.*", "incusbr.*", "ovs-.*",
            "kube-ipvs.*", "cilium.*", "zt.*", "tun.*", "ifb.*", "dummy.*",
        ]
        let devices: String = "device!~\"\(virtual.joined(separator: "|"))\",\(sel)"
        let receive: String = "sum(rate(node_network_receive_bytes_total{\(devices)}[\(window)]))"
        let transmit: String = "sum(rate(node_network_transmit_bytes_total{\(devices)}[\(window)]))"

        return [
            HostChart(title: "CPU", unit: "percent", queries: [HostQuery(expr: cpu, name: "CPU")]),
            HostChart(title: "Memory", unit: "percent", queries: [HostQuery(expr: memory, name: "Memory")]),
            HostChart(title: "Root disk", unit: "percent", queries: [HostQuery(expr: disk, name: "Root disk")]),
            HostChart(title: "Network", unit: "Bps", queries: [
                HostQuery(expr: receive, name: "rx"),
                HostQuery(expr: transmit, name: "tx")
            ]),
            HostChart(title: "Load", unit: "short", queries: [
                HostQuery(expr: "node_load1{\(sel)}", name: "load1"),
                HostQuery(expr: "node_load5{\(sel)}", name: "load5"),
                HostQuery(expr: "node_load15{\(sel)}", name: "load15")
            ])
        ]
    }
}

// MARK: - Chart card

private struct ChartRequest: Hashable {
    let chart: HostChart
    let range: TimeRange
    let reloadToken: Int
    let retryCount: Int
}

private struct ChartCard: View {
    @Environment(AppModel.self) private var model

    let chart: HostChart
    let range: TimeRange
    let reloadToken: Int

    @State private var series: [Series] = []
    @State private var loadError: Error? = nil
    @State private var loadedRange: TimeRange? = nil
    @State private var retryCount: Int = 0

    // Explicit, because private state would make the memberwise init private.
    init(chart: HostChart, range: TimeRange, reloadToken: Int) {
        self.chart = chart
        self.range = range
        self.reloadToken = reloadToken
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(chart.title)
                .font(.headline)
            if let loadError {
                ErrorBanner(loadError, retry: { retryCount += 1 })
            }
            if loadedRange == range {
                SeriesChart(series: series, unit: chart.unit)
            } else if loadError == nil {
                ProgressView()
                    .frame(maxWidth: .infinity)
                    .frame(height: 180)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 12))
        .task(id: ChartRequest(chart: chart, range: range, reloadToken: reloadToken, retryCount: retryCount)) {
            await load()
        }
    }

    private func load() async {
        let api: any GrafanaAPI = model.api
        let window: TimeRange = range
        let end: Date = Date()
        let start: Date = end.addingTimeInterval(-window.seconds)
        do {
            var result: [Series] = []
            for query in chart.queries {
                var fetched: [Series] = try await api.promRange(query.expr, start: start, end: end, step: window.step)
                for index in fetched.indices {
                    fetched[index].name = query.name
                }
                result.append(contentsOf: fetched)
            }
            if Task.isCancelled { return }
            series = result
            loadedRange = window
            loadError = nil
        } catch {
            if !Task.isCancelled {
                loadError = error
            }
        }
    }
}

// MARK: - Stats and alerts

private struct StatGrid: View {
    let host: HostSummary

    private let columns: [GridItem] = [GridItem(.adaptive(minimum: 100), spacing: 8)]

    var body: some View {
        LazyVGrid(columns: columns, spacing: 8) {
            StatTile(title: "CPU", value: percent(host.cpuPercent))
            StatTile(title: "Memory", value: percent(host.memoryPercent))
            StatTile(title: "Root disk", value: percent(host.rootDiskPercent))
            StatTile(title: "Load", value: load)
            StatTile(title: "Uptime", value: uptime)
            StatTile(title: "Cores", value: host.cpuCount.map { "\($0)" } ?? "-")
        }
    }

    private func percent(_ value: Double?) -> String {
        guard let value, value.isFinite else { return "-" }
        return Units.format(value, unit: "percent", decimals: 0)
    }

    private var load: String {
        guard let value = host.load1, value.isFinite else { return "-" }
        return Units.format(value, unit: "short", decimals: 2)
    }

    private var uptime: String {
        if !host.isUp { return "Down" }
        guard let value = host.uptimeSeconds, value.isFinite else { return "-" }
        return Units.format(value, unit: "dtdurations")
    }
}

private struct StatTile: View {
    let title: String
    let value: String

    var body: some View {
        VStack(spacing: 4) {
            Text(value)
                .font(.title3.bold())
                .monospacedDigit()
                .lineLimit(1)
                .minimumScaleFactor(0.6)
            Text(title)
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        .padding(10)
        .frame(maxWidth: .infinity)
        .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 12))
    }
}

private struct HostAlerts: View {
    let alerts: [AlertInstance]

    var body: some View {
        VStack(spacing: 8) {
            ForEach(alerts) { alert in
                HostAlertRow(alert: alert)
            }
        }
    }
}

private struct HostAlertRow: View {
    let alert: AlertInstance

    private var color: Color {
        alert.state == .firing ? .red : .orange
    }

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "bell.fill")
                .foregroundStyle(color)
            VStack(alignment: .leading, spacing: 2) {
                Text(alert.name)
                    .font(.subheadline.bold())
                Text(alert.state.rawValue.capitalized)
                    .font(.caption)
                    .foregroundStyle(color)
                if let summary = alert.annotations["summary"], !summary.isEmpty {
                    Text(summary)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(12)
        .background(color.opacity(0.12), in: RoundedRectangle(cornerRadius: 10))
    }
}

#Preview {
    NavigationStack {
        HostDetailView(host: HostSummary(
            name: "host-a",
            isUp: true,
            cpuPercent: 23,
            memoryPercent: 71,
            rootDiskPercent: 92,
            load1: 0.42,
            uptimeSeconds: 345_600,
            cpuCount: 8
        ))
    }
    .environment(AppModel(preview: PreviewGrafanaAPI()))
}
