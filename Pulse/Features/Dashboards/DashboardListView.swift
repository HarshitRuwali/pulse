import SwiftUI

struct DashboardListView: View {
    @Environment(AppModel.self) private var model

    @State private var dashboards: [DashboardRef] = []
    @State private var hasLoaded: Bool = false
    @State private var loadError: Error?
    @State private var reloadToken: Int = 0
    @State private var searchText: String = ""

    var body: some View {
        NavigationStack {
            List {
                if let loadError {
                    ErrorBanner(loadError, retry: { reloadToken += 1 })
                }
                if hasLoaded && filtered.isEmpty {
                    EmptyHint("No dashboards", systemImage: "square.grid.2x2", message: "Nothing to show.")
                }
                ForEach(folders, id: \.self) { folder in
                    Section(folder) {
                        ForEach(items(in: folder)) { ref in
                            NavigationLink {
                                DashboardView(ref: ref)
                            } label: {
                                VStack(alignment: .leading) {
                                    Text(ref.title)
                                    if !ref.tags.isEmpty {
                                        Text(ref.tags.joined(separator: ", "))
                                            .font(.caption)
                                            .foregroundStyle(.secondary)
                                    }
                                }
                            }
                        }
                    }
                }
            }
            .overlay {
                if !hasLoaded && loadError == nil {
                    ProgressView()
                }
            }
            .navigationTitle("Dashboards")
            .searchable(text: $searchText)
            .refreshable { await load() }
            .task(id: reloadToken) { await refreshLoop() }
        }
    }

    private var filtered: [DashboardRef] {
        if searchText.isEmpty { return dashboards }
        return dashboards.filter { ref in
            ref.title.localizedCaseInsensitiveContains(searchText)
                || folderName(ref).localizedCaseInsensitiveContains(searchText)
                || ref.tags.contains { $0.localizedCaseInsensitiveContains(searchText) }
        }
    }

    private var folders: [String] {
        Set(filtered.map { folderName($0) }).sorted { $0.localizedStandardCompare($1) == .orderedAscending }
    }

    private func folderName(_ ref: DashboardRef) -> String {
        ref.folder ?? "General"
    }

    private func items(in folder: String) -> [DashboardRef] {
        filtered
            .filter { folderName($0) == folder }
            .sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
    }

    private func refreshLoop() async {
        while !Task.isCancelled {
            await load()
            try? await Task.sleep(for: .seconds(max(model.refreshInterval, 5)))
        }
    }

    private func load() async {
        do {
            dashboards = try await model.api.searchDashboards(query: nil)
            hasLoaded = true
            loadError = nil
        } catch {
            if !Task.isCancelled {
                loadError = error
            }
        }
    }
}

#Preview {
    DashboardListView()
        .environment(AppModel(preview: PreviewGrafanaAPI()))
}
