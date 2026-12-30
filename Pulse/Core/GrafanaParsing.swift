import Foundation

// Decoding of Grafana, Prometheus and Loki JSON. Deliberately tolerant:
// one odd element is skipped instead of failing the whole answer.

extension GrafanaClient {
    static func jsonObject(_ data: Data) throws -> [String: Any] {
        guard let value = try? JSONSerialization.jsonObject(with: data),
              let object = value as? [String: Any]
        else {
            throw GrafanaError.decoding("expected a JSON object")
        }
        return object
    }

    private static func jsonArray(_ data: Data) throws -> [Any] {
        guard let value = try? JSONSerialization.jsonObject(with: data),
              let array = value as? [Any]
        else {
            throw GrafanaError.decoding("expected a JSON array")
        }
        return array
    }

    private static func dictionaries(_ value: Any?) -> [[String: Any]] {
        guard let array = value as? [Any] else { return [] }
        return array.compactMap { $0 as? [String: Any] }
    }

    private static func stringMap(_ value: Any?) -> [String: String] {
        guard let object = value as? [String: Any] else { return [:] }
        var result: [String: String] = [:]
        for (key, item) in object {
            if let text = item as? String {
                result[key] = text
            }
        }
        return result
    }

    private static func double(_ value: Any?) -> Double? {
        (value as? NSNumber)?.doubleValue
    }

    private static func int(_ value: Any?) -> Int? {
        (value as? NSNumber)?.intValue
    }

    // MARK: - Datasources

    static func parseDatasourceList(_ data: Data) throws -> [DatasourceRef] {
        let entries: [[String: Any]] = dictionaries(try jsonArray(data))
        return datasources(entries.map { (name: ($0["name"] as? String) ?? "", body: $0) }, defaultName: nil)
    }

    static func parseFrontendSettings(_ data: Data) throws -> [DatasourceRef] {
        let root: [String: Any] = try jsonObject(data)
        guard let map = root["datasources"] as? [String: Any] else {
            throw GrafanaError.decoding("no datasources in frontend settings")
        }
        var entries: [(name: String, body: [String: Any])] = []
        for (name, value) in map {
            if let body = value as? [String: Any] {
                entries.append((name: name, body: body))
            }
        }
        return datasources(entries, defaultName: root["defaultDatasource"] as? String)
    }

    /// Prometheus and Loki only, the default datasource first, then by name.
    private static func datasources(_ entries: [(name: String, body: [String: Any])],
                                    defaultName: String?) -> [DatasourceRef] {
        var found: [(isDefault: Bool, ref: DatasourceRef)] = []
        for entry in entries {
            guard let type = entry.body["type"] as? String,
                  type == "prometheus" || type == "loki",
                  let uid = entry.body["uid"] as? String, !uid.isEmpty
            else { continue }
            let name: String = (entry.body["name"] as? String) ?? entry.name
            let isDefault: Bool = ((entry.body["isDefault"] as? Bool) ?? false) || name == defaultName
            found.append((isDefault: isDefault, ref: DatasourceRef(uid: uid, name: name, type: type)))
        }
        found.sort { a, b in
            if a.isDefault != b.isDefault {
                return a.isDefault
            }
            return a.ref.name < b.ref.name
        }
        return found.map { $0.ref }
    }

    // MARK: - Prometheus

    private static func promData(_ data: Data) throws -> Any {
        let root: [String: Any] = try jsonObject(data)
        if (root["status"] as? String) == "error" {
            throw GrafanaError.query((root["error"] as? String) ?? "unknown error")
        }
        guard let payload = root["data"] else {
            throw GrafanaError.decoding("no data field")
        }
        return payload
    }

    /// A [unixSeconds, "value"] pair. Non-finite values give nil.
    private static func point(_ value: Any?) -> TimePoint? {
        guard let pair = value as? [Any], pair.count == 2,
              let seconds = double(pair[0]),
              let text = pair[1] as? String,
              let number = Double(text), number.isFinite
        else { return nil }
        return TimePoint(date: Date(timeIntervalSince1970: seconds), value: number)
    }

    static func parsePromResponse(_ data: Data, hostLabel: String = "host") throws -> PromResult {
        guard let payload = try promData(data) as? [String: Any],
              let type = payload["resultType"] as? String
        else {
            throw GrafanaError.decoding("no result type")
        }
        switch type {
        case "vector":
            let samples: [Sample] = dictionaries(payload["result"]).compactMap { (entry: [String: Any]) -> Sample? in
                guard let p = point(entry["value"]) else { return nil }
                return Sample(labels: stringMap(entry["metric"]), value: p.value)
            }
            return .vector(samples)
        case "matrix":
            let series: [Series] = dictionaries(payload["result"]).compactMap { (entry: [String: Any]) -> Series? in
                let values: [Any] = (entry["values"] as? [Any]) ?? []
                let points: [TimePoint] = values.compactMap { point($0) }
                if points.isEmpty { return nil }
                let labels: [String: String] = stringMap(entry["metric"])
                return Series(name: seriesName(labels, hostLabel: hostLabel), labels: labels, points: points)
            }
            return .matrix(distinctNames(series, hostLabel: hostLabel))
        case "scalar":
            guard let p = point(payload["result"]) else {
                return .vector([])
            }
            return .scalar(Sample(labels: [:], value: p.value))
        default:
            throw GrafanaError.decoding("unsupported result type \(type)")
        }
    }

    static func seriesName(_ labels: [String: String], hostLabel: String) -> String {
        if let host = labels[hostLabel], !host.isEmpty {
            return host
        }
        return compactLabels(labels, without: [])
    }

    private static func compactLabels(_ labels: [String: String], without: Set<String>) -> String {
        let keys: [String] = labels.keys.filter { $0 != "__name__" && !without.contains($0) }.sorted()
        if keys.isEmpty {
            return "value"
        }
        let body: String = keys.map { "\($0)=\(labels[$0] ?? "")" }.joined(separator: ",")
        return "{" + body + "}"
    }

    /// Several series of one host would share a name, so add their other labels.
    private static func distinctNames(_ series: [Series], hostLabel: String) -> [Series] {
        var counts: [String: Int] = [:]
        for line in series {
            counts[line.name, default: 0] += 1
        }
        return series.map { (line: Series) -> Series in
            guard (counts[line.name] ?? 0) > 1, line.labels[hostLabel] != nil else { return line }
            var renamed: Series = line
            renamed.name = line.name + " " + compactLabels(line.labels, without: [hostLabel])
            return renamed
        }
    }

    static func parseLabelValues(_ data: Data) throws -> [String] {
        guard let values = try promData(data) as? [Any] else {
            throw GrafanaError.decoding("label values are not a list")
        }
        return values.compactMap { $0 as? String }
    }

    // MARK: - Loki

    static func parseLoki(_ data: Data) throws -> [LogLine] {
        guard let payload = try promData(data) as? [String: Any] else {
            throw GrafanaError.decoding("no log data")
        }
        if let type = payload["resultType"] as? String, type != "streams" {
            throw GrafanaError.query("That query returns numbers, not log lines.")
        }
        var lines: [LogLine] = []
        for stream in dictionaries(payload["result"]) {
            let labels: [String: String] = stringMap(stream["stream"])
            let values: [Any] = (stream["values"] as? [Any]) ?? []
            for value in values {
                guard let pair = value as? [Any], pair.count >= 2,
                      let stamp = pair[0] as? String,
                      let nanoseconds = Int64(stamp),
                      let text = pair[1] as? String
                else { continue }
                let date = Date(timeIntervalSince1970: Double(nanoseconds) / 1_000_000_000)
                lines.append(LogLine(date: date, line: text, labels: labels))
            }
        }
        return lines.sorted { $0.date > $1.date }
    }

    // MARK: - Alerts

    static func parseAlerts(_ data: Data) throws -> [AlertInstance] {
        guard let payload = try promData(data) as? [String: Any] else {
            throw GrafanaError.decoding("no alert data")
        }
        let alerts: [AlertInstance] = dictionaries(payload["alerts"]).map { (entry: [String: Any]) -> AlertInstance in
            let labels: [String: String] = stringMap(entry["labels"])
            let value: String? = entry["value"] as? String
            return AlertInstance(
                name: labels["alertname"] ?? "Alert",
                state: alertState((entry["state"] as? String) ?? ""),
                labels: labels,
                annotations: stringMap(entry["annotations"]),
                activeSince: (entry["activeAt"] as? String).flatMap { parseDate($0) },
                value: (value?.isEmpty ?? true) ? nil : value
            )
        }
        return alerts.sorted { a, b in
            let left: Int = rank(a.state)
            let right: Int = rank(b.state)
            if left != right {
                return left < right
            }
            return a.name < b.name
        }
    }

    private static func rank(_ state: AlertState) -> Int {
        switch state {
        case .firing: return 0
        case .pending: return 1
        default: return 2
        }
    }

    /// Grafana may add a reason, e.g. "Normal (MissingSeries)"; only the first word counts.
    private static func alertState(_ raw: String) -> AlertState {
        let lower: String = raw.lowercased()
        let word: String = lower.split(separator: " ").first.map { String($0) } ?? ""
        switch word {
        case "alerting", "firing", "recovering": return .firing
        case "pending": return .pending
        case "nodata": return .nodata
        case "error": return .error
        default: return .normal
        }
    }

    /// ISO 8601 with any number of fraction digits. Grafana's zero time gives nil.
    static func parseDate(_ text: String) -> Date? {
        if text.hasPrefix("0001-") {
            return nil
        }
        var whole: String = text
        var fraction: Double = 0
        if let dot = text.firstIndex(of: ".") {
            var end: String.Index = text.index(after: dot)
            while end < text.endIndex, text[end].isNumber {
                end = text.index(after: end)
            }
            let digits: Substring = text[text.index(after: dot)..<end]
            fraction = Double("0." + String(digits)) ?? 0
            whole = String(text[..<dot]) + String(text[end...])
        }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        return formatter.date(from: whole)?.addingTimeInterval(fraction)
    }

    // MARK: - Dashboards

    static func parseSearch(_ data: Data) throws -> [DashboardRef] {
        dictionaries(try jsonArray(data)).compactMap { (entry: [String: Any]) -> DashboardRef? in
            guard let uid = entry["uid"] as? String, !uid.isEmpty else { return nil }
            return DashboardRef(
                uid: uid,
                title: (entry["title"] as? String) ?? uid,
                folder: entry["folderTitle"] as? String,
                tags: ((entry["tags"] as? [Any]) ?? []).compactMap { $0 as? String }
            )
        }
    }

    static func parseDashboard(_ data: Data) throws -> Dashboard {
        let root: [String: Any] = try jsonObject(data)
        guard let body = root["dashboard"] as? [String: Any] else {
            throw GrafanaError.decoding("no dashboard in the answer")
        }
        let meta: [String: Any] = (root["meta"] as? [String: Any]) ?? [:]
        let ref = DashboardRef(
            uid: (body["uid"] as? String) ?? "",
            title: (body["title"] as? String) ?? "Dashboard",
            folder: meta["folderTitle"] as? String,
            tags: ((body["tags"] as? [Any]) ?? []).compactMap { $0 as? String }
        )
        let templating: [String: Any] = (body["templating"] as? [String: Any]) ?? [:]
        let variables: [TemplateVariable] = dictionaries(templating["list"]).compactMap { variable($0) }
        return Dashboard(ref: ref, panels: flattenPanels(body), variables: variables)
    }

    private static func layoutOrder(_ panels: [[String: Any]]) -> [[String: Any]] {
        let keyed: [(y: Int, x: Int, index: Int, panel: [String: Any])] = panels.enumerated().map { index, panel in
            let grid: [String: Any] = (panel["gridPos"] as? [String: Any]) ?? [:]
            return (y: int(grid["y"]) ?? 0, x: int(grid["x"]) ?? 0, index: index, panel: panel)
        }
        return keyed.sorted { a, b in
            if a.y != b.y { return a.y < b.y }
            if a.x != b.x { return a.x < b.x }
            return a.index < b.index
        }.map { $0.panel }
    }

    private static func flattenPanels(_ body: [String: Any]) -> [Panel] {
        var raw: [(panel: [String: Any], row: String?)] = []
        var rowTitle: String? = nil
        for entry in layoutOrder(dictionaries(body["panels"])) {
            if (entry["type"] as? String) == "row" {
                rowTitle = (entry["title"] as? String) ?? ""
                for child in layoutOrder(dictionaries(entry["panels"])) {
                    raw.append((panel: child, row: rowTitle))
                }
            } else {
                raw.append((panel: entry, row: rowTitle))
            }
        }
        // Very old dashboards keep panels in "rows".
        if raw.isEmpty {
            for row in dictionaries(body["rows"]) {
                for child in dictionaries(row["panels"]) {
                    raw.append((panel: child, row: row["title"] as? String))
                }
            }
        }

        var usedIDs: Set<Int> = []
        var spareID: Int = -1
        return raw.map { (item: (panel: [String: Any], row: String?)) -> Panel in
            var id: Int
            if let own = int(item.panel["id"]), !usedIDs.contains(own) {
                id = own
            } else {
                id = spareID
                spareID -= 1
            }
            usedIDs.insert(id)
            return panel(item.panel, id: id, rowTitle: item.row)
        }
    }

    private static func panelKind(_ type: String) -> PanelKind {
        switch type {
        case "timeseries", "graph": return .timeseries
        case "stat", "singlestat": return .stat
        case "gauge": return .gauge
        case "bargauge": return .bargauge
        case "table", "table-old": return .table
        case "text": return .text
        default: return .unsupported
        }
    }

    private static func panel(_ raw: [String: Any], id: Int, rowTitle: String?) -> Panel {
        let fieldConfig: [String: Any] = (raw["fieldConfig"] as? [String: Any]) ?? [:]
        let defaults: [String: Any] = (fieldConfig["defaults"] as? [String: Any]) ?? [:]
        let thresholdConfig: [String: Any] = (defaults["thresholds"] as? [String: Any]) ?? [:]
        var thresholds: [Threshold] = dictionaries(thresholdConfig["steps"]).compactMap { (step: [String: Any]) -> Threshold? in
            guard let color = step["color"] as? String else { return nil }
            return Threshold(value: double(step["value"]), color: color)
        }
        thresholds.sort { a, b in
            (a.value ?? -Double.infinity) < (b.value ?? -Double.infinity)
        }

        var targets: [PanelTarget] = []
        for (index, target) in dictionaries(raw["targets"]).enumerated() {
            if (target["hide"] as? Bool) == true { continue }
            var expression: String = (target["expr"] as? String) ?? ""
            var source: (uid: String?, type: String?) = datasource(target["datasource"] ?? raw["datasource"])
            if expression.isEmpty {
                // Prometheus and Loki targets use expr. A target with only query or
                // rawSql belongs to another datasource, even when it names no type.
                expression = (target["query"] as? String) ?? (target["rawSql"] as? String) ?? ""
                source.type = source.type ?? "unknown"
            }
            if expression.isEmpty { continue }
            targets.append(PanelTarget(
                refId: (target["refId"] as? String) ?? "Q\(index)",
                expr: expression,
                legendFormat: target["legendFormat"] as? String,
                datasourceUID: source.uid,
                datasourceType: source.type
            ))
        }

        let options: [String: Any] = (raw["options"] as? [String: Any]) ?? [:]
        let kind: PanelKind = panelKind((raw["type"] as? String) ?? "")
        var text: String? = nil
        if kind == .text {
            text = (options["content"] as? String) ?? (raw["content"] as? String)
        }

        return Panel(
            id: id,
            title: (raw["title"] as? String) ?? "",
            kind: kind,
            unit: defaults["unit"] as? String,
            decimals: int(defaults["decimals"]),
            min: double(defaults["min"]),
            max: double(defaults["max"]),
            thresholds: thresholds,
            targets: targets,
            text: text,
            rowTitle: rowTitle,
            thresholdsArePercent: (thresholdConfig["mode"] as? String) == "percentage"
        )
    }

    /// Plain names and variables such as "$datasource" mean the default datasource.
    private static func datasource(_ value: Any?) -> (uid: String?, type: String?) {
        guard let object = value as? [String: Any] else {
            return (uid: nil, type: nil)
        }
        var uid: String? = object["uid"] as? String
        if let text = uid, text.isEmpty || text.contains("$") || text.hasPrefix("-- ") {
            uid = nil
        }
        var type: String? = object["type"] as? String
        if let text = type, text.contains("$") {
            type = nil
        }
        return (uid: uid, type: type)
    }

    private static func strings(_ value: Any?) -> [String] {
        if let text = value as? String {
            return [text]
        }
        if let array = value as? [Any] {
            return array.compactMap { $0 as? String }
        }
        return []
    }

    private static func variable(_ raw: [String: Any]) -> TemplateVariable? {
        let supported: Set<String> = ["query", "custom", "interval", "constant", "textbox"]
        guard let type = raw["type"] as? String, supported.contains(type),
              let name = raw["name"] as? String, !name.isEmpty
        else { return nil }

        var query: String? = raw["query"] as? String
        if query == nil, let object = raw["query"] as? [String: Any] {
            query = object["query"] as? String
        }
        if query == nil {
            query = raw["definition"] as? String
        }

        let currentObject: [String: Any] = (raw["current"] as? [String: Any]) ?? [:]
        var current: [String] = strings(currentObject["value"])

        var options: [String] = []
        for option in dictionaries(raw["options"]) {
            let value: String? = strings(option["value"]).first ?? strings(option["text"]).first
            if let found = value, found != "$__all" {
                options.append(found)
            }
        }
        if options.isEmpty, type == "custom" || type == "interval", let list = query {
            options = list.split(separator: ",").compactMap { (part: Substring) -> String? in
                var item: String = part.trimmingCharacters(in: .whitespaces)
                // "label : value" pairs keep the value.
                if type == "custom", let separator = item.range(of: " : ") {
                    item = String(item[separator.upperBound...])
                }
                return item.isEmpty ? nil : item
            }
        }
        if current.isEmpty, type == "constant" || type == "textbox", let value = query, !value.isEmpty {
            current = [value]
        }

        return TemplateVariable(
            name: name,
            label: raw["label"] as? String,
            query: query,
            options: options,
            current: current,
            includeAll: (raw["includeAll"] as? Bool) ?? false,
            multi: (raw["multi"] as? Bool) ?? false
        )
    }
}
