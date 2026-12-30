import SwiftUI

struct AlertsView: View {
    @Environment(AppModel.self) private var model

    @State private var alerts: [AlertInstance] = []
    @State private var hasLoaded: Bool = false
    @State private var loadError: Error?
    @State private var reloadToken: Int = 0
    @State private var showOther: Bool = false
    @State private var selected: AlertInstance?

    var body: some View {
        NavigationStack {
            List {
                if let loadError {
                    ErrorBanner(loadError, retry: { reloadToken += 1 })
                }
                if hasLoaded && firing.isEmpty && broken.isEmpty && pending.isEmpty {
                    EmptyHint("All clear", systemImage: "checkmark.seal", message: "No alerts are firing, pending or failing.")
                }
                alertSection("Firing", items: firing)
                alertSection("Error or no data", items: broken)
                alertSection("Pending", items: pending)
                otherSection
            }
            .overlay {
                if !hasLoaded && loadError == nil {
                    ProgressView()
                }
            }
            .navigationTitle("Alerts")
            .refreshable { await load() }
            .task(id: reloadToken) { await refreshLoop() }
            .sheet(item: $selected) { alert in
                AlertDetailView(alert: alert)
            }
        }
    }

    private var firing: [AlertInstance] { sorted(alerts.filter { $0.state == .firing }) }
    private var pending: [AlertInstance] { sorted(alerts.filter { $0.state == .pending }) }
    /// Rules that cannot evaluate: as worth a look as a firing alert.
    private var broken: [AlertInstance] { sorted(alerts.filter { $0.state.needsAttention && $0.state != .firing }) }
    private var other: [AlertInstance] { sorted(alerts.filter { $0.state == .normal }) }

    private func sorted(_ items: [AlertInstance]) -> [AlertInstance] {
        items.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    @ViewBuilder
    private func alertSection(_ title: String, items: [AlertInstance]) -> some View {
        if !items.isEmpty {
            Section("\(title) (\(items.count))") {
                ForEach(items) { alert in
                    row(alert)
                }
            }
        }
    }

    @ViewBuilder
    private var otherSection: some View {
        if !other.isEmpty {
            Section {
                if showOther {
                    ForEach(other) { alert in
                        row(alert)
                    }
                }
            } header: {
                Button {
                    showOther.toggle()
                } label: {
                    HStack {
                        Text("Other (\(other.count))")
                        Spacer()
                        Image(systemName: showOther ? "chevron.down" : "chevron.right")
                    }
                }
            }
        }
    }

    private func row(_ alert: AlertInstance) -> some View {
        Button {
            selected = alert
        } label: {
            AlertRow(alert: alert, hostLabel: model.settings?.hostLabel ?? "host")
        }
        .buttonStyle(.plain)
    }

    private func refreshLoop() async {
        while !Task.isCancelled {
            await load()
            try? await Task.sleep(for: .seconds(max(model.refreshInterval, 5)))
        }
    }

    private func load() async {
        do {
            alerts = try await model.api.alerts()
            hasLoaded = true
            loadError = nil
        } catch {
            if !Task.isCancelled {
                loadError = error
            }
        }
    }
}

private struct AlertRow: View {
    let alert: AlertInstance
    let hostLabel: String

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Circle()
                    .fill(color)
                    .frame(width: 8, height: 8)
                Text(alert.name)
                    .font(.headline)
            }
            HStack(spacing: 6) {
                if let host = alert.labels[hostLabel] {
                    AlertChip(text: host)
                }
                if let severity = alert.labels["severity"] {
                    AlertChip(text: severity)
                }
            }
            if let summary = alert.annotations["summary"], !summary.isEmpty {
                Text(summary)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            if let since = alert.activeSince {
                (Text("Active for ") + Text(since, style: .relative))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }

    private var color: Color {
        switch alert.state {
        case .firing, .error: return .red
        case .pending, .nodata: return .orange
        case .normal: return .green
        }
    }
}

private struct AlertChip: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.caption)
            .padding(.horizontal, 8)
            .padding(.vertical, 2)
            .background(Color.secondary.opacity(0.15), in: Capsule())
    }
}

private struct AlertDetailView: View {
    @Environment(\.dismiss) private var dismiss
    let alert: AlertInstance

    var body: some View {
        NavigationStack {
            List {
                Section("State") {
                    LabeledContent("State", value: alert.state.rawValue)
                    if let since = alert.activeSince {
                        LabeledContent("Active since", value: since.formatted(date: .abbreviated, time: .shortened))
                    }
                    if let value = alert.value, !value.isEmpty {
                        LabeledContent("Value", value: value)
                    }
                }
                if let runbookURL {
                    Section {
                        Link("Open runbook", destination: runbookURL)
                    }
                }
                pairs("Annotations", alert.annotations)
                pairs("Labels", alert.labels)
            }
            .navigationTitle(alert.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
    }

    private var runbookURL: URL? {
        guard let text = alert.annotations["runbook_url"],
              let url = URL(string: text),
              let scheme = url.scheme?.lowercased(),
              scheme == "https" || scheme == "http"
        else { return nil }
        return url
    }

    @ViewBuilder
    private func pairs(_ title: String, _ values: [String: String]) -> some View {
        if !values.isEmpty {
            Section(title) {
                ForEach(values.keys.sorted(), id: \.self) { key in
                    VStack(alignment: .leading) {
                        Text(key)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        Text(values[key] ?? "")
                            .textSelection(.enabled)
                    }
                }
            }
        }
    }
}

#Preview {
    AlertsView()
        .environment(AppModel(preview: PreviewGrafanaAPI()))
}
