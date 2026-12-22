import SwiftUI

@main
struct PulseApp: App {
    @State private var model = AppModel()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
        }
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var model
    /// Firing, error and no-data alerts.
    @State private var firingCount: Int = 0

    var body: some View {
        if model.isConfigured {
            tabs
        } else {
            SetupView()
        }
    }

    private var tabs: some View {
        TabView {
            // Keyed on the connection: switching servers starts each data tab
            // afresh, with its navigation stack popped and old loads cancelled.
            FleetView()
                .id(model.connectionID)
                .tabItem { Label("Fleet", systemImage: "server.rack") }
            AlertsView()
                .id(model.connectionID)
                .tabItem { Label("Alerts", systemImage: "bell.badge") }
                .badge(firingCount)
            DashboardListView()
                .id(model.connectionID)
                .tabItem { Label("Dashboards", systemImage: "square.grid.2x2") }
            SettingsView()
                .tabItem { Label("Settings", systemImage: "gearshape") }
        }
        .task(id: model.connectionID) {
            await watchAlerts()
        }
    }

    private func watchAlerts() async {
        firingCount = 0
        while !Task.isCancelled {
            // Errors are ignored here; the Alerts screen shows them.
            if let alerts = try? await model.api.alerts() {
                firingCount = alerts.filter { $0.state.needsAttention }.count
            }
            try? await Task.sleep(for: .seconds(max(model.refreshInterval, 5)))
        }
    }
}

#Preview {
    RootView()
        .environment(AppModel(preview: PreviewGrafanaAPI()))
}
