import SwiftUI
import UIKit

struct LogsView: View {
    private let query: String
    private let title: String

    @Environment(AppModel.self) private var model

    @State private var range: TimeRange = .hour1
    @State private var rows: [LogRow] = []
    @State private var hasLoaded: Bool = false
    @State private var loadError: Error?
    @State private var reloadToken: Int = 0
    @State private var filterText: String = ""

    init(query: String, title: String) {
        self.query = query
        self.title = title
    }

    var body: some View {
        List {
            TimeRangePicker(selection: $range)
            if let loadError {
                ErrorBanner(loadError, retry: { reloadToken += 1 })
            }
            if !hasLoaded && loadError == nil {
                ProgressView()
                    .frame(maxWidth: .infinity)
            } else if hasLoaded && visibleRows.isEmpty {
                EmptyHint("No log lines", systemImage: "doc.text.magnifyingglass", message: "Try a longer range or another filter.")
            }
            ForEach(visibleRows) { row in
                LogRowView(line: row.line)
            }
        }
        .listStyle(.plain)
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $filterText, prompt: "Filter loaded lines")
        .refreshable { await load() }
        .task(id: LoadKey(query: query, range: range, reload: reloadToken)) {
            await refreshLoop()
        }
    }

    private struct LoadKey: Equatable {
        var query: String
        var range: TimeRange
        var reload: Int
    }

    private var visibleRows: [LogRow] {
        if filterText.isEmpty { return rows }
        return rows.filter { $0.line.line.localizedCaseInsensitiveContains(filterText) }
    }

    private func refreshLoop() async {
        while !Task.isCancelled {
            await load()
            try? await Task.sleep(for: .seconds(max(model.refreshInterval, 5)))
        }
    }

    private func load() async {
        let end = Date()
        let start: Date = end.addingTimeInterval(-range.seconds)
        do {
            let lines: [LogLine] = try await model.api.lokiRange(query, start: start, end: end, limit: 500)
            if Task.isCancelled { return }
            let newestFirst: [LogLine] = lines.sorted { $0.date > $1.date }
            rows = newestFirst.enumerated().map { LogRow(id: $0.offset, line: $0.element) }
            hasLoaded = true
            loadError = nil
        } catch {
            if !Task.isCancelled {
                loadError = error
            }
        }
    }
}

/// Position based identity: two identical lines can share a timestamp.
private struct LogRow: Identifiable {
    var id: Int
    var line: LogLine
}

private struct LogRowView: View {
    let line: LogLine

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(line.date.formatted(date: .abbreviated, time: .standard))
                .font(.caption2.monospaced())
                .foregroundStyle(.secondary)
            Text(line.line)
                .font(.caption.monospaced())
                .foregroundStyle(color)
        }
        .contextMenu {
            Button {
                UIPasteboard.general.string = line.line
            } label: {
                Label("Copy line", systemImage: "doc.on.doc")
            }
        }
    }

    private var color: Color {
        let lower: String = line.line.lowercased()
        if lower.contains("level=error") || line.line.contains("ERROR") {
            return .red
        }
        if lower.contains("level=warn") || line.line.contains("WARN") {
            return .orange
        }
        return .primary
    }
}

/// A free LogQL field above the log list.
struct LogQueryView: View {
    @State private var text: String = ""
    @State private var submitted: String = ""

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                TextField("LogQL query", text: $text)
                    .textFieldStyle(.roundedBorder)
                    .font(.body.monospaced())
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.search)
                    .onSubmit(run)
                Button("Run", action: run)
                    .disabled(trimmed.isEmpty)
            }
            .padding()
            if submitted.isEmpty {
                EmptyHint("Explore logs", systemImage: "doc.text.magnifyingglass", message: "Enter a LogQL query and run it.")
                    .frame(maxHeight: .infinity)
            } else {
                LogsView(query: submitted, title: "Explore logs")
                    .id(submitted)
            }
        }
        .navigationTitle("Explore logs")
        .navigationBarTitleDisplayMode(.inline)
    }

    private var trimmed: String {
        text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func run() {
        if !trimmed.isEmpty {
            submitted = trimmed
        }
    }
}

#Preview {
    NavigationStack {
        LogsView(query: "{host=\"host-a\"}", title: "host-a")
    }
    .environment(AppModel(preview: PreviewGrafanaAPI()))
}
