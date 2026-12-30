import SwiftUI

@main
struct PulseApp: App {
    @State private var model = AppModel()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .preferredColorScheme(model.appearance.colorScheme)
        }
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if model.isConfigured {
            MainTabs()
        } else {
            SetupView()
        }
    }
}

private struct MainTabs: View {
    private enum Tab: Hashable {
        case fleet, alerts, dashboards, settings
    }

    @Environment(AppModel.self) private var model
    @State private var selection: Tab = .fleet
    /// Firing, error and no-data alerts.
    @State private var firingCount: Int = 0

    var body: some View {
        TabView(selection: $selection) {
            // Keyed on the connection: switching servers starts each data tab
            // afresh, with its navigation stack popped and old loads cancelled.
            // The tags are required: TabView otherwise tells tabs apart by id,
            // and these share one, so a tap on Alerts would land on Fleet.
            FleetView()
                .id(model.connectionID)
                .tabItem { Label("Fleet", systemImage: "server.rack") }
                .tag(Tab.fleet)
            AlertsView()
                .id(model.connectionID)
                .tabItem { Label("Alerts", systemImage: "bell.badge") }
                .badge(firingCount)
                .tag(Tab.alerts)
            DashboardListView()
                .id(model.connectionID)
                .tabItem { Label("Dashboards", systemImage: "square.grid.2x2") }
                .tag(Tab.dashboards)
            SettingsView()
                .tabItem { Label("Settings", systemImage: "gearshape") }
                .tag(Tab.settings)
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
