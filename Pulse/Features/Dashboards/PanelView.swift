import SwiftUI

/// One dashboard panel as a card. Loads its own data and fails on its own.
struct PanelView: View {
    let panel: Panel
    let variables: [TemplateVariable]
    let range: TimeRange
    let refreshToken: Int
    let dashboardUID: String

    @Environment(AppModel.self) private var model

    @State private var series: [Series] = []
    @State private var values: [PanelValue] = []
    @State private var hasLoaded: Bool = false
    @State private var loadError: Error?
    @State private var retryToken: Int = 0

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !panel.title.isEmpty {
                Text(panel.title)
                    .font(.subheadline.weight(.semibold))
            }
            content
        }
        .padding()
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 12))
        .task(id: loadKey) { await refreshLoop() }
    }

    private struct LoadKey: Equatable {
        var panel: Panel
        var variables: [TemplateVariable]
        var range: TimeRange
        var refresh: Int
        var retry: Int
    }

    private var loadKey: LoadKey {
        LoadKey(panel: panel, variables: variables, range: range, refresh: refreshToken, retry: retryToken)
    }

    /// Targets the app can run: PromQL for the Prometheus datasource in Settings.
    /// A nil UID or type means the dashboard default, which is assumed to be it.
    private var queryTargets: [PanelTarget] {
        let prometheusUID: String? = model.settings?.prometheusUID
        return panel.targets.filter { target in
            guard !target.expr.isEmpty else { return false }
            let typeMatches: Bool = target.datasourceType == nil || target.datasourceType == "prometheus"
            let uidMatches: Bool = target.datasourceUID == nil || target.datasourceUID == prometheusUID
            return typeMatches && uidMatches
        }
    }

    /// Targets left out because they use Loki or another datasource.
    private var skippedTargets: [PanelTarget] {
        let kept: [PanelTarget] = queryTargets
        return panel.targets.filter { !$0.expr.isEmpty && !kept.contains($0) }
    }

    private var skippedNote: String {
        skippedTargets.allSatisfy { $0.datasourceType == "loki" }
            ? "Log queries are not shown in this panel."
            : "Queries for other datasources are not shown in this panel."
    }

    private var needsData: Bool {
        switch panel.kind {
        case .timeseries, .stat, .gauge, .bargauge, .table: return true
        case .text, .row, .unsupported: return false
        }
    }

    @ViewBuilder
    private var content: some View {
        switch panel.kind {
        case .text:
            Text(markdown)
        case .unsupported:
            unsupportedContent
        case .row:
            EmptyView()
        case .timeseries, .stat, .gauge, .bargauge, .table:
            dataContent
        }
    }

    @ViewBuilder
    private var dataContent: some View {
        if queryTargets.isEmpty {
            if skippedTargets.isEmpty {
                note("This panel has no query.")
            } else {
                note(skippedNote)
                openInGrafana
            }
        } else if let loadError {
            ErrorBanner(loadError, retry: { retryToken += 1 })
        } else if !hasLoaded {
            ProgressView()
                .frame(maxWidth: .infinity)
        } else if panel.kind == .timeseries {
            if series.isEmpty {
                note("No data")
            } else {
                SeriesChart(series: series, unit: panel.unit, thresholds: seriesThresholds)
                partialNote
            }
        } else if values.isEmpty {
            note("No data")
        } else if panel.kind == .table {
            tableContent
            partialNote
        } else {
            tiles
            partialNote
        }
    }

    @ViewBuilder
    private var partialNote: some View {
        if !skippedTargets.isEmpty {
            note(skippedNote)
        }
    }

    @ViewBuilder
    private var openInGrafana: some View {
        if let url = grafanaURL {
            Link("Open in Grafana", destination: url)
        }
    }

    private func note(_ text: String) -> some View {
        Text(text)
            .font(.caption)
            .foregroundStyle(.secondary)
    }

    private var tiles: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 130), alignment: .top)], spacing: 12) {
            ForEach(Array(values.prefix(12))) { item in
                tile(item)
            }
        }
    }

    private func tile(_ item: PanelValue) -> some View {
        let color: Color = thresholdColor(item.value)
        return VStack(spacing: 4) {
            Text(Units.format(item.value, unit: panel.unit, decimals: panel.decimals))
                .font(.title.weight(.semibold))
                .foregroundStyle(color)
                .lineLimit(1)
                .minimumScaleFactor(0.5)
            if panel.kind == .gauge, let low = panel.min, let high = panel.max, high > low, item.value.isFinite {
                Gauge(value: min(max(item.value, low), high), in: low...high) {
                    EmptyView()
                }
                .gaugeStyle(.accessoryLinearCapacity)
                .tint(color)
            }
            if values.count > 1 {
                Text(item.name)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
        }
        .frame(maxWidth: .infinity)
    }

    private var tableContent: some View {
        VStack(spacing: 6) {
            ForEach(Array(values.prefix(100))) { item in
                HStack(alignment: .firstTextBaseline) {
                    Text(item.name)
                        .font(.caption)
                    Spacer()
                    Text(Units.format(item.value, unit: panel.unit, decimals: panel.decimals))
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(thresholdColor(item.value))
                }
                Divider()
            }
        }
    }

    private var seriesThresholds: [Threshold] {
        let numbers: [Double] = series.flatMap { $0.points.map(\.value) }.filter(\.isFinite)
        return panel.absoluteThresholds(dataMin: numbers.min(), dataMax: numbers.max())
    }

    private var valueThresholds: [Threshold] {
        let numbers: [Double] = values.map(\.value).filter(\.isFinite)
        return panel.absoluteThresholds(dataMin: numbers.min(), dataMax: numbers.max())
    }

    /// Colour of the highest threshold at or below the value.
    private func thresholdColor(_ value: Double) -> Color {
        var result: Color = .primary
        for threshold in valueThresholds {
            if let limit = threshold.value, limit > value { continue }
            result = GrafanaColor.color(threshold.color)
        }
        return result
    }

    private var markdown: AttributedString {
        let text: String = panel.text ?? ""
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        if let parsed = try? AttributedString(markdown: text, options: options) {
            return parsed
        }
        return AttributedString(text)
    }

    @ViewBuilder
    private var unsupportedContent: some View {
        note("This panel type is not drawn in the app.")
        openInGrafana
    }

    private var grafanaURL: URL? {
        guard let base = model.settings?.baseURL else { return nil }
        let page: URL = base.appendingPathComponent("d").appendingPathComponent(dashboardUID)
        var components = URLComponents(url: page, resolvingAgainstBaseURL: false)
        components?.queryItems = [URLQueryItem(name: "viewPanel", value: String(panel.id))]
        return components?.url
    }

    private func refreshLoop() async {
        guard needsData, !queryTargets.isEmpty else { return }
        while !Task.isCancelled {
            await load()
            try? await Task.sleep(for: .seconds(max(model.refreshInterval, 5)))
        }
    }

    private func substituted(_ text: String) -> String {
        TemplateEngine.substitute(text, variables: variables, range: range, step: range.step)
    }

    private func load() async {
        do {
            if panel.kind == .timeseries {
                let result: [Series] = try await loadSeries()
                if Task.isCancelled { return }
                series = result
            } else {
                let result: [PanelValue] = try await loadValues()
                if Task.isCancelled { return }
                values = result
            }
            hasLoaded = true
            loadError = nil
        } catch {
            if !Task.isCancelled {
                loadError = error
            }
        }
    }

    private func loadSeries() async throws -> [Series] {
        let end = Date()
        let start: Date = end.addingTimeInterval(-range.seconds)
        var result: [Series] = []
        var seen: Set<String> = []
        for target in queryTargets {
            let found: [Series] = try await model.api.promRange(
                substituted(target.expr),
                start: start,
                end: end,
                step: range.step
            )
            let format: String? = target.legendFormat.map { substituted($0) }
            for var line in found {
                if let name = TemplateEngine.legend(format, labels: line.labels) {
                    line.name = name
                }
                // Two targets can return the same name and labels.
                if seen.contains(line.id) {
                    line.name += " (\(target.refId))"
                }
                seen.insert(line.id)
                result.append(line)
            }
        }
        return result
    }

    private func loadValues() async throws -> [PanelValue] {
        var result: [PanelValue] = []
        for target in queryTargets {
            let samples: [Sample] = try await model.api.promInstant(substituted(target.expr), at: nil)
            let format: String? = target.legendFormat.map { substituted($0) }
            for sample in samples {
                let labelText: String = sample.labels
                    .filter { $0.key != "__name__" }
                    .sorted { $0.key < $1.key }
                    .map { "\($0.key)=\($0.value)" }
                    .joined(separator: ", ")
                let fallback: String = labelText.isEmpty ? target.refId : labelText
                let legend: String? = TemplateEngine.legend(format, labels: sample.labels)
                result.append(PanelValue(
                    id: result.count,
                    name: legend ?? fallback,
                    value: sample.value
                ))
            }
        }
        return result
    }
}

private struct PanelValue: Identifiable {
    var id: Int
    var name: String
    var value: Double
}
