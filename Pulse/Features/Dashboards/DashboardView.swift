import SwiftUI

struct DashboardView: View {
    let ref: DashboardRef

    @Environment(AppModel.self) private var model

    @State private var dashboard: Dashboard?
    @State private var variables: [TemplateVariable] = []
    @State private var isReady: Bool = false
    @State private var loadError: Error?
    @State private var variableError: Error?
    @State private var range: TimeRange = .hour1
    @State private var refreshToken: Int = 0
    @State private var collapsed: Set<Int> = []
    /// Bumped by each resolveVariables run; an older run stops at its next await.
    @State private var resolveGeneration: Int = 0
    /// The variable a run is waiting on; nil when every variable is resolved.
    @State private var pendingIndex: Int?

    init(ref: DashboardRef) {
        self.ref = ref
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                if let loadError {
                    ErrorBanner(loadError, retry: { Task { await load() } })
                }
                if let variableError {
                    ErrorBanner(variableError, retry: { Task { await resolveVariables(startingAt: 0) } })
                }
                if !variables.isEmpty {
                    variableBar
                }
                TimeRangePicker(selection: $range)
                if isReady {
                    panelList
                } else if loadError == nil {
                    ProgressView()
                        .frame(maxWidth: .infinity)
                }
            }
            .padding()
        }
        .navigationTitle(ref.title)
        .navigationBarTitleDisplayMode(.inline)
        .task(id: ref.uid) {
            if !isReady {
                await load()
            }
        }
        .refreshable { await refresh() }
    }

    private var variableBar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack {
                ForEach(variables) { variable in
                    VariableMenu(variable: variable) { values in
                        select(values, for: variable.name)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private var panelList: some View {
        if groups.isEmpty {
            EmptyHint("No panels", systemImage: "rectangle.dashed", message: "This dashboard has no panels.")
        }
        ForEach(groups) { group in
            if let title = group.title {
                Button {
                    toggle(group.id)
                } label: {
                    HStack {
                        Image(systemName: collapsed.contains(group.id) ? "chevron.right" : "chevron.down")
                        Text(title)
                            .font(.headline)
                        Spacer()
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            if !collapsed.contains(group.id) {
                ForEach(group.panels) { panel in
                    PanelView(
                        panel: panel,
                        variables: variables,
                        range: range,
                        refreshToken: refreshToken,
                        dashboardUID: ref.uid
                    )
                }
            }
        }
    }

    /// Consecutive panels under the same row title.
    private var groups: [PanelGroup] {
        var result: [PanelGroup] = []
        for panel in dashboard?.panels ?? [] where panel.kind != .row {
            if let last = result.indices.last, result[last].title == panel.rowTitle {
                result[last].panels.append(panel)
            } else {
                result.append(PanelGroup(id: result.count, title: panel.rowTitle, panels: [panel]))
            }
        }
        return result
    }

    private func toggle(_ id: Int) {
        if collapsed.contains(id) {
            collapsed.remove(id)
        } else {
            collapsed.insert(id)
        }
    }

    private func load() async {
        do {
            let loaded: Dashboard = try await model.api.dashboard(uid: ref.uid)
            dashboard = loaded
            variables = loaded.variables
            loadError = nil
            await resolveVariables(startingAt: 0)
            if !Task.isCancelled {
                isReady = true
            }
        } catch {
            if !Task.isCancelled {
                loadError = error
            }
        }
    }

    private func refresh() async {
        if isReady {
            await resolveVariables(startingAt: 0)
            refreshToken += 1
        } else {
            await load()
        }
    }

    private func select(_ values: [String], for name: String) {
        guard let index = variables.firstIndex(where: { $0.name == name }) else { return }
        variables[index].current = values
        Task { await resolveVariables(startingAt: index + 1) }
    }

    /// Resolves label_values variables in order, so later queries can use
    /// earlier selections. Other kinds keep the options they came with.
    private func resolveVariables(startingAt start: Int) async {
        resolveGeneration &+= 1
        let generation: Int = resolveGeneration
        var failure: Error?
        // Take over what an overtaken run had not resolved yet.
        var index: Int = min(start, pendingIndex ?? start)
        while index < variables.count {
            pendingIndex = index
            let variable: TemplateVariable = variables[index]
            if let query = variable.query, let request = LabelValuesQuery(query) {
                let match: String? = request.match.map {
                    TemplateEngine.substitute($0, variables: variables, range: range, step: range.step)
                }
                do {
                    let values: [String] = try await model.api.promLabelValues(label: request.label, match: match)
                    // A newer selection started its own run, built on newer values.
                    guard generation == resolveGeneration else { return }
                    if index < variables.count, variables[index].name == variable.name {
                        variables[index].options = values
                        variables[index].current = validSelection(variables[index])
                    }
                } catch {
                    guard generation == resolveGeneration else { return }
                    failure = error
                }
            }
            index += 1
        }
        pendingIndex = nil
        if !Task.isCancelled && generation == resolveGeneration {
            variableError = failure
        }
    }

    private func validSelection(_ variable: TemplateVariable) -> [String] {
        if variable.includeAll && variable.current.contains("$__all") {
            return ["$__all"]
        }
        let kept: [String] = variable.current.filter { variable.options.contains($0) }
        if !kept.isEmpty { return kept }
        if variable.includeAll { return ["$__all"] }
        if let first = variable.options.first { return [first] }
        return variable.current
    }
}

private struct PanelGroup: Identifiable {
    var id: Int
    var title: String?
    var panels: [Panel]
}

/// label_values(label) or label_values(metric, label).
private struct LabelValuesQuery {
    var label: String
    var match: String?

    init?(_ query: String) {
        let text: String = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let prefix: String = "label_values("
        guard text.hasPrefix(prefix), text.hasSuffix(")") else { return nil }
        let inner: String = String(text.dropFirst(prefix.count).dropLast())
        if let comma = inner.lastIndex(of: ",") {
            label = String(inner[inner.index(after: comma)...]).trimmingCharacters(in: .whitespaces)
            match = String(inner[..<comma]).trimmingCharacters(in: .whitespaces)
        } else {
            label = inner.trimmingCharacters(in: .whitespaces)
            match = nil
        }
        if label.isEmpty { return nil }
    }
}

private struct VariableMenu: View {
    let variable: TemplateVariable
    let onChange: ([String]) -> Void

    private static let all: String = "$__all"

    var body: some View {
        Menu {
            if variable.includeAll {
                Button {
                    onChange([Self.all])
                } label: {
                    checkLabel("All", isOn: variable.current.contains(Self.all))
                }
            }
            ForEach(variable.options.filter { $0 != Self.all }, id: \.self) { option in
                if variable.multi {
                    Toggle(option, isOn: binding(for: option))
                } else {
                    Button {
                        onChange([option])
                    } label: {
                        checkLabel(option, isOn: variable.current.contains(option))
                    }
                }
            }
        } label: {
            HStack(spacing: 4) {
                Text("\(variable.label ?? variable.name): \(summary)")
                    .lineLimit(1)
                Image(systemName: "chevron.down")
            }
            .font(.subheadline)
        }
        .menuActionDismissBehavior(variable.multi ? .disabled : .automatic)
        .buttonStyle(.bordered)
    }

    private var summary: String {
        if variable.current.contains(Self.all) { return "All" }
        if variable.current.count > 1 { return "\(variable.current.count) selected" }
        return variable.current.first ?? "None"
    }

    @ViewBuilder
    private func checkLabel(_ title: String, isOn: Bool) -> some View {
        if isOn {
            Label(title, systemImage: "checkmark")
        } else {
            Text(title)
        }
    }

    private func binding(for option: String) -> Binding<Bool> {
        Binding<Bool>(
            get: { variable.current.contains(option) },
            set: { isOn in
                var chosen: Set<String> = Set(variable.current.filter { $0 != Self.all })
                if isOn {
                    chosen.insert(option)
                } else {
                    chosen.remove(option)
                }
                let ordered: [String] = variable.options.filter { chosen.contains($0) }
                if !ordered.isEmpty {
                    onChange(ordered)
                } else if variable.includeAll {
                    onChange([Self.all])
                }
            }
        )
    }
}

#Preview {
    NavigationStack {
        DashboardView(ref: DashboardRef(uid: "preview-fleet", title: "Preview", folder: nil, tags: []))
    }
    .environment(AppModel(preview: PreviewGrafanaAPI()))
}
