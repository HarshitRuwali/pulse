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
                        Text("The saved address and token are removed from this device.")
                    }
                }
            }
            .navigationTitle("Settings")
            .task(id: LoadKey(connection: model.connectionID, reload: reloadToken)) {
                await load()
            }
            .refreshable { await load() }
            .onChange(of: model.connectionID) {
                // Nothing shown may come from the previous server.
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
            Section("Datasources") {
                ForEach(datasources) { source in
                    LabeledContent {
                        if isInUse(source) {
                            Label("In use", systemImage: "checkmark")
                        }
                    } label: {
                        Text(source.name)
                        Text(source.type)
                    }
                }
            }
        }
    }

    private var refreshSection: some View {
        @Bindable var bindable = model
        return Section("Refresh") {
            Stepper(value: $bindable.refreshInterval, in: 10...300, step: 10) {
                Text("Every \(Int(model.refreshInterval)) s")
            }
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
