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
            FleetView()
                .tabItem { Label("Fleet", systemImage: "server.rack") }
            AlertsView()
                .tabItem { Label("Alerts", systemImage: "bell.badge") }
                .badge(firingCount)
            DashboardListView()
                .tabItem { Label("Dashboards", systemImage: "square.grid.2x2") }
            SettingsView()
                .tabItem { Label("Settings", systemImage: "gearshape") }
        }
        .task(id: model.settings) {
            await watchAlerts()
        }
    }

    private func watchAlerts() async {
        firingCount = 0
        while !Task.isCancelled {
            // Errors are ignored here; the Alerts screen shows them.
            if let alerts = try? await model.api.alerts() {
                firingCount = alerts.filter { $0.state == .firing }.count
            }
            try? await Task.sleep(for: .seconds(max(model.refreshInterval, 5)))
        }
    }
}

#Preview {
    RootView()
        .environment(AppModel(preview: PreviewGrafanaAPI()))
}
