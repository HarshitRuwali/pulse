import SwiftUI

struct SettingsView: View {
    @Environment(AppModel.self) private var model

    @State private var datasources: [DatasourceRef] = []
    @State private var version: String?
    @State private var loadError: Error?
    @State private var reloadToken: Int = 0
    @State private var confirmingSignOut: Bool = false

    var body: some View {
        NavigationStack {
            Form {
                if let loadError {
                    ErrorBanner(loadError, retry: { reloadToken += 1 })
                }
                currentSection
                datasourceSection
                ConnectionForm()
                refreshSection
                appearanceSection
                Section {
                    NavigationLink("Explore logs") {
                        LogQueryView()
                    }
                }
                Section {
                    Button("Sign out", role: .destructive) {
                        confirmingSignOut = true
                    }
                    .confirmationDialog("Sign out?", isPresented: $confirmingSignOut, titleVisibility: .visible) {
                        Button("Sign out", role: .destructive) {
                            model.signOut()
                        }
                        Button("Cancel", role: .cancel) {}
                    } message: {
                        Text("The saved address, token and remembered hosts are removed from this device.")
                    }
                }
            }
            .navigationTitle("Settings")
            .task(id: LoadKey(connection: model.connectionID, reload: reloadToken)) {
                await load()
            }
            .refreshable { await load() }
            .onChange(of: model.settings?.baseURL) {
                // Nothing shown may come from the previous server. Choosing another
                // datasource on the same server keeps the list in place.
                version = nil
                datasources = []
                loadError = nil
            }
        }
    }

    private struct LoadKey: Equatable {
        var connection: Int
        var reload: Int
    }

    private var currentSection: some View {
        Section("Connection") {
            LabeledContent("Address", value: model.settings?.baseURL.absoluteString ?? "Not set")
            LabeledContent("Host label", value: model.settings?.hostLabel ?? "host")
            LabeledContent("Token", value: model.isConfigured ? "Saved" : "Not set")
            LabeledContent("Grafana version", value: version ?? "Unknown")
        }
    }

    @ViewBuilder
    private var datasourceSection: some View {
        if !datasources.isEmpty {
            Section {
                ForEach(datasources) { source in
                    Button {
                        model.useDatasource(source)
                    } label: {
                        HStack {
                            VStack(alignment: .leading) {
                                Text(source.name)
                                Text(source.type)
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                            }
                            Spacer()
                            if isInUse(source) {
                                Image(systemName: "checkmark")
                                    .foregroundStyle(Color.accentColor)
                                    .accessibilityLabel("In use")
                            }
                        }
                        .contentShape(Rectangle())
                    }
                    .tint(.primary)
                }
            } header: {
                Text("Datasources")
            } footer: {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Tap a Prometheus or Loki datasource to use it. A tick marks the ones in use.")
                    ForEach(missingKinds, id: \.self) { kind in
                        Text("The \(kind) datasource in use is no longer in Grafana. Choose another.")
                            .foregroundStyle(.red)
                    }
                }
            }
        }
    }

    /// Kinds whose saved UID is not among the datasources Grafana lists now.
    private var missingKinds: [String] {
        guard let settings = model.settings else { return [] }
        var result: [String] = []
        let uids: Set<String> = Set(datasources.map(\.uid))
        if let uid = settings.prometheusUID, !uids.contains(uid) { result.append("Prometheus") }
        if let uid = settings.lokiUID, !uids.contains(uid) { result.append("Loki") }
        return result
    }

    private var refreshSection: some View {
        @Bindable var bindable = model
        return Section("Refresh") {
            Stepper(value: $bindable.refreshInterval, in: 10...300, step: 10) {
                Text("Every \(Int(model.refreshInterval)) s")
            }
        }
    }

    private var appearanceSection: some View {
        @Bindable var bindable = model
        return Section("Appearance") {
            Picker("Appearance", selection: $bindable.appearance) {
                ForEach(Appearance.allCases) { option in
                    Text(option.title).tag(option)
                }
            }
            .pickerStyle(.segmented)
        }
    }

    private func isInUse(_ source: DatasourceRef) -> Bool {
        source.uid == model.settings?.prometheusUID || source.uid == model.settings?.lokiUID
    }

    private func load() async {
        let connection: Int = model.connectionID
        do {
            let newVersion: String = try await model.api.checkConnection()
            let found: [DatasourceRef] = try await model.api.discoverDatasources()
            guard connection == model.connectionID else { return }
            version = newVersion
            datasources = found
            loadError = nil
        } catch {
            if !Task.isCancelled && connection == model.connectionID {
                loadError = error
            }
        }
    }
}

#Preview {
    SettingsView()
        .environment(AppModel(preview: PreviewGrafanaAPI()))
}
