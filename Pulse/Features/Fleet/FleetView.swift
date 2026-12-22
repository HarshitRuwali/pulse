import SwiftUI

/// All machines, down ones first.
struct FleetView: View {
    @Environment(AppModel.self) private var model

    @State private var hosts: [HostSummary] = []
    @State private var firingCount: Int? = nil
    @State private var loadError: Error? = nil
    @State private var hasLoaded: Bool = false
    @State private var search: String = ""

    var body: some View {
        NavigationStack {
            content
                .navigationTitle("Fleet")
                .navigationDestination(for: HostSummary.self) { host in
                    HostDetailView(host: host)
                }
                .searchable(text: $search, prompt: "Search hosts")
                .refreshable { await load() }
                .task(id: model.settings) { await refreshLoop() }
        }
    }

    private var visibleHosts: [HostSummary] {
        let matching: [HostSummary] = search.isEmpty
            ? hosts
            : hosts.filter { $0.name.localizedCaseInsensitiveContains(search) }
        return matching.sorted { lhs, rhs in
            if lhs.isUp != rhs.isUp { return !lhs.isUp }
            return lhs.name.localizedStandardCompare(rhs.name) == .orderedAscending
        }
    }

    private var content: some View {
        List {
            if let loadError {
                ErrorBanner(loadError, retry: { Task { await load() } })
                    .listRowSeparator(.hidden)
            }
            if !hosts.isEmpty {
                Section {
                    FleetHeader(
                        upCount: hosts.filter { $0.isUp }.count,
                        downCount: hosts.filter { !$0.isUp }.count,
                        firingCount: firingCount
                    )
                }
                Section {
                    // The list keys on the host name, so a refresh keeps row identity.
                    ForEach(visibleHosts) { host in
                        NavigationLink(value: host) {
                            HostRow(host: host)
                        }
                        .swipeActions {
                            if host.isRemembered {
                                Button("Forget", role: .destructive) {
                                    model.forgetHost(host.name)
                                    hosts.removeAll { $0.name == host.name }
                                }
                            }
                        }
                    }
                }
            }
        }
        .overlay { emptyState }
    }

    @ViewBuilder
    private var emptyState: some View {
        if hosts.isEmpty && loadError == nil {
            if hasLoaded {
                EmptyHint(
                    "No hosts",
                    systemImage: "server.rack",
                    message: "Grafana returned no hosts. The host label in Settings might be wrong."
                )
            } else {
                ProgressView()
            }
        } else if !hosts.isEmpty && visibleHosts.isEmpty {
            ContentUnavailableView.search(text: search)
        }
    }

    private func refreshLoop() async {
        while !Task.isCancelled {
            await load()
            let interval: TimeInterval = max(model.refreshInterval, 5)
            do {
                try await Task.sleep(for: .seconds(interval))
            } catch {
                return
            }
        }
    }

    private func load() async {
        let api: any GrafanaAPI = model.api
        let source: ConnectionSettings? = model.settings
        async let alertCount: Int? = Self.firingAlerts(api)
        do {
            let fetched: [HostSummary] = try await api.hosts()
            hosts = model.withKnownHosts(fetched, fetchedWith: source)
            loadError = nil
            hasLoaded = true
        } catch {
            if !Task.isCancelled {
                loadError = error
                hasLoaded = true
            }
        }
        let count: Int? = await alertCount
        if !Task.isCancelled {
            firingCount = count
        }
    }

    /// Nil when alerts cannot be read; the fleet list still works without them.
    private static func firingAlerts(_ api: any GrafanaAPI) async -> Int? {
        do {
            let alerts: [AlertInstance] = try await api.alerts()
            return alerts.filter { $0.state == .firing }.count
        } catch {
            return nil
        }
    }
}

private struct FleetHeader: View {
    let upCount: Int
    let downCount: Int
    let firingCount: Int?

    var body: some View {
        HStack {
            HeaderCount(value: "\(upCount)", title: "Up", color: .green)
            HeaderCount(value: "\(downCount)", title: "Down", color: downCount > 0 ? .red : .secondary)
            HeaderCount(
                value: firingCount.map { "\($0)" } ?? "-",
                title: "Firing alerts",
                color: (firingCount ?? 0) > 0 ? .red : .secondary
            )
        }
    }
}

private struct HeaderCount: View {
    let value: String
    let title: String
    let color: Color

    var body: some View {
        VStack(spacing: 2) {
            Text(value)
                .font(.title2.bold())
                .monospacedDigit()
                .foregroundStyle(color)
            Text(title)
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity)
    }
}

private struct HostRow: View {
    let host: HostSummary

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Circle()
                    .fill(host.isUp ? Color.green : Color.red)
                    .frame(width: 10, height: 10)
                    .accessibilityLabel(host.isUp ? "Up" : "Down")
                Text(host.name)
                    .font(.headline)
                    .lineLimit(1)
                Spacer()
                Text(uptimeText)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            HStack(spacing: 12) {
                UsageBar(title: "CPU", percent: host.cpuPercent)
                UsageBar(title: "Mem", percent: host.memoryPercent)
                UsageBar(title: "Disk", percent: host.rootDiskPercent)
            }
        }
        .padding(.vertical, 4)
    }

    private var uptimeText: String {
        if host.isRemembered { return "Not reporting" }
        if !host.isUp { return "Down" }
        guard let uptime = host.uptimeSeconds else { return "" }
        return Units.format(uptime, unit: "dtdurations")
    }
}

private struct UsageBar: View {
    let title: String
    let percent: Double?

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack {
                Text(title)
                Spacer(minLength: 2)
                Text(valueText)
                    .monospacedDigit()
            }
            .font(.caption2)
            .foregroundStyle(.secondary)
            GeometryReader { proxy in
                ZStack(alignment: .leading) {
                    Capsule().fill(Color.secondary.opacity(0.2))
                    Capsule()
                        .fill(color)
                        .frame(width: proxy.size.width * fraction)
                }
            }
            .frame(height: 6)
        }
        .accessibilityElement(children: .combine)
    }

    private var finitePercent: Double? {
        guard let percent, percent.isFinite else { return nil }
        return percent
    }

    private var fraction: CGFloat {
        CGFloat(min(max((finitePercent ?? 0) / 100, 0), 1))
    }

    private var valueText: String {
        guard let value = finitePercent else { return "-" }
        return Units.format(value, unit: "percent", decimals: 0)
    }

    private var color: Color {
        let value: Double = finitePercent ?? 0
        if value >= 90 { return .red }
        if value >= 70 { return .orange }
        return .green
    }
}

#Preview {
    FleetView()
        .environment(AppModel(preview: PreviewGrafanaAPI()))
}
