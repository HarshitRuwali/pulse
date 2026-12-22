import Foundation
import Testing
@testable import Pulse

final class FixtureBundleToken {}

private func fixture(_ name: String) throws -> Data {
    let bundle = Bundle(for: FixtureBundleToken.self)
    let url: URL? = bundle.url(forResource: name, withExtension: "json")
        ?? bundle.url(forResource: name, withExtension: "json", subdirectory: "Fixtures")
    let found: URL = try #require(url)
    return try Data(contentsOf: found)
}

struct GrafanaDecodingTests {
    @Test func vector() throws {
        let result = try GrafanaClient.parsePromResponse(try fixture("prom_vector"))
        guard case let .vector(samples) = result else {
            Issue.record("expected a vector")
            return
        }
        #expect(samples.count == 2)
        #expect(samples.first?.labels["host"] == "host-a")
        #expect(samples.last?.value == 42.5)
    }

    @Test func matrixSkipsNonFiniteAndNamesSeries() throws {
        let result = try GrafanaClient.parsePromResponse(try fixture("prom_matrix"))
        guard case let .matrix(series) = result else {
            Issue.record("expected a matrix")
            return
        }
        #expect(series.map { $0.name } == ["host-a", "host-b {device=eth0}", "host-b {device=eth1}"])
        #expect(series.first?.points.count == 2)
    }

    @Test func errorResponse() throws {
        let data = try fixture("prom_error")
        #expect(throws: GrafanaError.query("parse error: unexpected end of input")) {
            try GrafanaClient.parsePromResponse(data)
        }
    }

    @Test func lokiNewestFirst() throws {
        let lines = try GrafanaClient.parseLoki(try fixture("loki_streams"))
        #expect(lines.map { $0.line } == ["level=error third", "second", "level=info first"])
        #expect(lines.first?.labels["job"] == "system")
    }

    @Test func alerts() throws {
        let alerts = try GrafanaClient.parseAlerts(try fixture("alerts"))
        #expect(alerts.map { $0.name } == ["Down", "Waiting", "Quiet", "Silent"])
        #expect(alerts.map { $0.state } == [.firing, .pending, .normal, .nodata])
        #expect(alerts[0].activeSince != nil)
        #expect(alerts[2].activeSince == nil)
        #expect(alerts[2].value == nil)
    }

    @Test func dashboardPanels() throws {
        let dashboard = try GrafanaClient.parseDashboard(try fixture("dashboard"))
        #expect(dashboard.ref.uid == "example-dash")
        #expect(dashboard.ref.folder == "Example folder")
        let titles: [String] = dashboard.panels.map { $0.title }
        #expect(titles == ["CPU", "", "Note", "Logs", "First child", "Second child"])
        #expect(Set(dashboard.panels.map { $0.id }).count == dashboard.panels.count)

        let cpu = try #require(dashboard.panels.first)
        #expect(cpu.kind == .timeseries)
        #expect(cpu.unit == "percent")
        #expect(cpu.thresholds.count == 2)
        #expect(cpu.thresholds.first?.value == nil)
        #expect(cpu.thresholdsArePercent)
        #expect(dashboard.panels[2].thresholdsArePercent == false)
        #expect(cpu.targets.count == 1)
        #expect(cpu.targets.first?.datasourceUID == "example-prom")

        #expect(dashboard.panels[1].kind == .unsupported)
        #expect(dashboard.panels[2].text == "# Hello")
        #expect(dashboard.panels[3].targets.first?.datasourceUID == nil)
        #expect(dashboard.panels[3].targets.first?.datasourceType == "loki")
        #expect(dashboard.panels[4].rowTitle == "Collapsed")
        #expect(dashboard.panels[4].targets.first?.datasourceUID == nil)
        #expect(dashboard.panels[0].rowTitle == nil)
    }

    @Test func dashboardVariables() throws {
        let dashboard = try GrafanaClient.parseDashboard(try fixture("dashboard"))
        #expect(dashboard.variables.map { $0.name } == ["host", "mode", "job", "window"])
        #expect(dashboard.variables[0].query == "label_values(node_uname_info, host)")
        #expect(dashboard.variables[0].current == ["$__all"])
        #expect(dashboard.variables[0].includeAll)
        #expect(dashboard.variables[1].options == ["idle", "system"])
        #expect(dashboard.variables[2].current == ["node"])
        #expect(dashboard.variables[3].options == ["1m", "5m"])
    }

    @Test func frontendSettings() throws {
        let found = try GrafanaClient.parseFrontendSettings(try fixture("frontend_settings"))
        #expect(found.map { $0.uid } == ["example-prom", "example-loki"])
    }

    @Test func unitFormatting() {
        #expect(Units.format(42.14, unit: "percent") == "42.1%")
        #expect(Units.format(0.5, unit: "percentunit") == "50%")
        #expect(Units.format(1536, unit: "bytes") == "1.5 KiB")
        #expect(Units.format(1500, unit: "decbytes") == "1.5 kB")
        #expect(Units.format(2_000_000, unit: "Bps") == "2 MB/s")
        #expect(Units.format(273_600, unit: "s") == "3d 4h")
        #expect(Units.format(720, unit: "dtdurations") == "12m")
        #expect(Units.format(250, unit: "ms") == "250ms")
        #expect(Units.format(1200, unit: "short") == "1.2K")
        #expect(Units.format(150.4, unit: nil) == "150")
        #expect(Units.format(3, unit: "none", decimals: 2) == "3.00")
    }

    @Test func promStringEscaping() {
        #expect(GrafanaClient.promString("host-a") == "\"host-a\"")
        #expect(GrafanaClient.promString("a\"b\\c") == "\"a\\\"b\\\\c\"")
        #expect(GrafanaClient.regexEscape("a.b(c)") == "a\\.b\\(c\\)")
    }
}

struct PanelParsingTests {
    @Test func queryOnlyTargetIsNotTakenForPrometheus() throws {
        let json = #"""
        {"dashboard": {"uid": "example-dash", "title": "Example", "panels": [
          {"id": 1, "type": "stat", "title": "Old", "datasource": "Other",
           "fieldConfig": {"defaults": {"thresholds": {"mode": "absolute",
             "steps": [{"color": "green", "value": null}, {"color": "red", "value": 5}]}}},
           "targets": [{"refId": "A", "query": "SELECT 1"}, {"refId": "B", "expr": "up"}]}
        ]}, "meta": {}}
        """#
        let panel = try #require(try GrafanaClient.parseDashboard(Data(json.utf8)).panels.first)
        #expect(panel.targets.map(\.datasourceType) == ["unknown", nil])
        #expect(panel.thresholdsArePercent == false)
        #expect(panel.thresholds.map(\.value) == [nil, 5])
    }
}

struct PanelThresholdTests {
    private func panel(min: Double?, max: Double?, percent: Bool) -> Panel {
        Panel(id: 1, title: "", kind: .stat, unit: nil, decimals: nil, min: min, max: max,
              thresholds: [Threshold(value: nil, color: "green"), Threshold(value: 80, color: "red")],
              targets: [], text: nil, rowTitle: nil, thresholdsArePercent: percent)
    }

    @Test func absoluteThresholdsAreUnchanged() {
        let values = panel(min: 0, max: 1000, percent: false).absoluteThresholds(dataMin: 0, dataMax: 10)
        #expect(values.map(\.value) == [nil, 80])
    }

    @Test func percentThresholdsUsePanelRange() {
        let values = panel(min: 0, max: 1000, percent: true).absoluteThresholds(dataMin: 0, dataMax: 10)
        #expect(values.map(\.value) == [nil, 800])
    }

    @Test func percentThresholdsFallBackToDataRange() {
        let values = panel(min: nil, max: nil, percent: true).absoluteThresholds(dataMin: 10, dataMax: 20)
        #expect(values.map(\.value) == [nil, 18])
    }

    @Test func percentThresholdsOnASingleValueKeepBase() {
        let values = panel(min: nil, max: nil, percent: true).absoluteThresholds(dataMin: 42, dataMax: 42)
        #expect(values.map(\.value) == [nil])
    }

    @Test func percentThresholdsWithoutRangeKeepBase() {
        let values = panel(min: nil, max: nil, percent: true).absoluteThresholds(dataMin: nil, dataMax: nil)
        #expect(values.map(\.value) == [nil])
    }
}
