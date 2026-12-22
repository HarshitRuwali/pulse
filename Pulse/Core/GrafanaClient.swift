import Foundation

/// A decoded Prometheus query answer.
enum PromResult: Equatable, Sendable {
    case vector([Sample])
    case matrix([Series])
    case scalar(Sample)
}

/// Read-only Grafana client. Every request carries the token as a Bearer header.
struct GrafanaClient: GrafanaAPI {
    private let settings: ConnectionSettings
    private let token: String
    private let session: URLSession

    private static let timeout: TimeInterval = 15

    init(settings: ConnectionSettings, token: String, session: URLSession = .shared) {
        self.settings = settings
        self.token = token
        self.session = session
    }

    // MARK: - Connection

    func checkConnection() async throws -> String {
        let health: Data = try await get("/api/health")
        let object: [String: Any] = try GrafanaClient.jsonObject(health)
        let version: String = (object["version"] as? String) ?? "unknown"
        // health needs no auth, so prove the token separately.
        _ = try await get("/api/search", query: [URLQueryItem(name: "limit", value: "1")])
        return version
    }

    func discoverDatasources() async throws -> [DatasourceRef] {
        do {
            let data: Data = try await get("/api/datasources")
            return try GrafanaClient.parseDatasourceList(data)
        } catch is GrafanaError {
            let data: Data = try await get("/api/frontend/settings")
            return try GrafanaClient.parseFrontendSettings(data)
        }
    }

    // MARK: - Prometheus

    func promInstant(_ query: String, at: Date?) async throws -> [Sample] {
        var form: [URLQueryItem] = [URLQueryItem(name: "query", value: query)]
        if let time = at {
            form.append(URLQueryItem(name: "time", value: GrafanaClient.unixSeconds(time)))
        }
        let path: String = try promBase() + "/api/v1/query"
        let data: Data = try await queryData(path, method: "POST", items: form)
        switch try GrafanaClient.parsePromResponse(data, hostLabel: settings.hostLabel) {
        case let .vector(samples):
            return samples
        case let .scalar(sample):
            return [sample]
        case let .matrix(series):
            return series.compactMap { (line: Series) -> Sample? in
                guard let last = line.points.last else { return nil }
                return Sample(labels: line.labels, value: last.value)
            }
        }
    }

    func promRange(_ query: String, start: Date, end: Date, step: TimeInterval) async throws -> [Series] {
        let seconds: Int = max(1, Int(step.rounded()))
        let form: [URLQueryItem] = [
            URLQueryItem(name: "query", value: query),
            URLQueryItem(name: "start", value: GrafanaClient.unixSeconds(start)),
            URLQueryItem(name: "end", value: GrafanaClient.unixSeconds(end)),
            URLQueryItem(name: "step", value: String(seconds)),
        ]
        let path: String = try promBase() + "/api/v1/query_range"
        let data: Data = try await queryData(path, method: "POST", items: form)
        switch try GrafanaClient.parsePromResponse(data, hostLabel: settings.hostLabel) {
        case let .matrix(series):
            return series
        case let .vector(samples):
            return samples.map { (sample: Sample) -> Series in
                Series(name: GrafanaClient.seriesName(sample.labels, hostLabel: settings.hostLabel),
                       labels: sample.labels,
                       points: [TimePoint(date: end, value: sample.value)])
            }
        case let .scalar(sample):
            return [Series(name: "value", labels: [:], points: [TimePoint(date: end, value: sample.value)])]
        }
    }

    func promLabelValues(label: String, match: String?) async throws -> [String] {
        var items: [URLQueryItem] = []
        if let selector = match, !selector.isEmpty {
            items.append(URLQueryItem(name: "match[]", value: selector))
        }
        let path: String = try promBase() + "/api/v1/label/" + GrafanaClient.pathSegment(label) + "/values"
        let data: Data = try await queryData(path, method: "GET", items: items)
        return try GrafanaClient.parseLabelValues(data)
    }

    // MARK: - Loki

    func lokiRange(_ query: String, start: Date, end: Date, limit: Int) async throws -> [LogLine] {
        guard let uid = settings.lokiUID, !uid.isEmpty else {
            throw GrafanaError.query("No Loki datasource was found.")
        }
        let items: [URLQueryItem] = [
            URLQueryItem(name: "query", value: query),
            URLQueryItem(name: "start", value: GrafanaClient.unixNanoseconds(start)),
            URLQueryItem(name: "end", value: GrafanaClient.unixNanoseconds(end)),
            URLQueryItem(name: "limit", value: String(limit)),
            URLQueryItem(name: "direction", value: "backward"),
        ]
        let path: String = "/api/datasources/proxy/uid/" + GrafanaClient.pathSegment(uid) + "/loki/api/v1/query_range"
        do {
            let data: Data = try await queryData(path, method: "GET", items: items)
            return try GrafanaClient.parseLoki(data)
        } catch let GrafanaError.http(code, body) where code == 400 {
            // Loki reports LogQL mistakes as plain text.
            throw GrafanaError.query(String(body.prefix(200)))
        }
    }

    // MARK: - Alerts and dashboards

    func alerts() async throws -> [AlertInstance] {
        let data: Data = try await get("/api/prometheus/grafana/api/v1/alerts")
        return try GrafanaClient.parseAlerts(data)
    }

    func searchDashboards(query: String?) async throws -> [DashboardRef] {
        var items: [URLQueryItem] = [
            URLQueryItem(name: "type", value: "dash-db"),
            URLQueryItem(name: "limit", value: "1000"),
        ]
        if let text = query, !text.isEmpty {
            items.append(URLQueryItem(name: "query", value: text))
        }
        let data: Data = try await get("/api/search", query: items)
        return try GrafanaClient.parseSearch(data)
    }

    func dashboard(uid: String) async throws -> Dashboard {
        let data: Data = try await get("/api/dashboards/uid/" + GrafanaClient.pathSegment(uid))
        var result: Dashboard = try GrafanaClient.parseDashboard(data)
        if result.ref.uid.isEmpty {
            result.ref.uid = uid
        }
        return result
    }

    // MARK: - Hosts

    func hosts() async throws -> [HostSummary] {
        let label: String = settings.hostLabel
        let knownQuery = "max by (\(label)) (max_over_time(node_uname_info[6h]))"
        let infoQuery = "max by (\(label), nodename, release, role, os) (max_over_time(node_uname_info[6h]))"
        let presentQuery = "max by (\(label)) (node_uname_info)"
        let upQuery = "max by (\(label)) (up{\(label)!=\"\"})"
        let cpuQuery = "100 * (1 - avg by (\(label)) (rate(node_cpu_seconds_total{mode=\"idle\"}[5m])))"
        let memQuery = "100 * (1 - (sum by (\(label)) (node_memory_MemAvailable_bytes) / sum by (\(label)) (node_memory_MemTotal_bytes)))"
        let rootFilter = "{mountpoint=\"/\",fstype!~\"tmpfs|overlay\"}"
        let diskQuery = "100 * (1 - (max by (\(label)) (node_filesystem_avail_bytes\(rootFilter)) / max by (\(label)) (node_filesystem_size_bytes\(rootFilter))))"
        let loadQuery = "max by (\(label)) (node_load1)"
        let uptimeQuery = "max by (\(label)) (time() - node_boot_time_seconds)"
        let coresQuery = "count by (\(label)) (node_cpu_seconds_total{mode=\"idle\"})"

        async let knownTask = promInstant(knownQuery, at: nil)
        async let infoTask = optionalSamples(infoQuery)
        async let presentTask = optionalSamples(presentQuery)
        async let upTask = optionalSamples(upQuery)
        async let cpuTask = optionalSamples(cpuQuery)
        async let memTask = optionalSamples(memQuery)
        async let diskTask = optionalSamples(diskQuery)
        async let loadTask = optionalSamples(loadQuery)
        async let uptimeTask = optionalSamples(uptimeQuery)
        async let coresTask = optionalSamples(coresQuery)

        let known: [Sample] = try await knownTask
        let info: [Sample] = await infoTask ?? []
        let present: [Sample]? = await presentTask
        let up: [String: Double] = GrafanaClient.byHost(await upTask ?? [], label: label)
        let cpu: [String: Double] = GrafanaClient.byHost(await cpuTask ?? [], label: label)
        let mem: [String: Double] = GrafanaClient.byHost(await memTask ?? [], label: label)
        let disk: [String: Double] = GrafanaClient.byHost(await diskTask ?? [], label: label)
        let load: [String: Double] = GrafanaClient.byHost(await loadTask ?? [], label: label)
        let uptime: [String: Double] = GrafanaClient.byHost(await uptimeTask ?? [], label: label)
        let cores: [String: Double] = GrafanaClient.byHost(await coresTask ?? [], label: label)
        try Task.checkCancellation()

        let presentNames: Set<String>? = present.map { samples in
            Set(samples.compactMap { $0.labels[label] })
        }

        var extras: [String: [String: String]] = [:]
        for sample in info {
            guard let name = sample.labels[label] else { continue }
            var other: [String: String] = sample.labels.filter { !$0.value.isEmpty }
            other[label] = nil
            other["__name__"] = nil
            extras[name] = other
        }

        let names: Set<String> = Set(known.compactMap { $0.labels[label] }.filter { !$0.isEmpty })
        let result: [HostSummary] = names.map { (name: String) -> HostSummary in
            let isUp: Bool
            if let current = presentNames {
                // node_uname_info present means node_exporter answers. up is the
                // best of the host's targets, so one failed side exporter
                // (cAdvisor, promtail) does not mark the whole host down.
                isUp = current.contains(name) && up[name] != 0
            } else {
                // The presence query failed: only an explicit up == 1 counts.
                isUp = up[name] == 1
            }
            return HostSummary(
                name: name,
                isUp: isUp,
                cpuPercent: cpu[name],
                memoryPercent: mem[name],
                rootDiskPercent: disk[name],
                load1: load[name],
                uptimeSeconds: uptime[name],
                cpuCount: cores[name].map { Int($0) },
                extraLabels: extras[name] ?? [:]
            )
        }
        return result.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    /// A query whose failure must not fail the caller. Nil means it failed.
    private func optionalSamples(_ query: String) async -> [Sample]? {
        try? await promInstant(query, at: nil)
    }

    private static func byHost(_ samples: [Sample], label: String) -> [String: Double] {
        var result: [String: Double] = [:]
        for sample in samples {
            if let name = sample.labels[label] {
                result[name] = sample.value
            }
        }
        return result
    }

    // MARK: - Query text helpers

    /// A PromQL or LogQL double-quoted string literal.
    static func promString(_ s: String) -> String {
        let escaped: String = s
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "\"", with: "\\\"")
        return "\"" + escaped + "\""
    }

    /// Escapes RE2 metacharacters. Wrap the result in promString before use in a query.
    static func regexEscape(_ s: String) -> String {
        let special: Set<Character> = ["\\", ".", "+", "*", "?", "(", ")", "|", "[", "]", "{", "}", "^", "$"]
        var result: String = ""
        for character in s {
            if special.contains(character) {
                result.append("\\")
            }
            result.append(character)
        }
        return result
    }

    // MARK: - Transport

    private func promBase() throws -> String {
        guard let uid = settings.prometheusUID, !uid.isEmpty else {
            throw GrafanaError.query("No Prometheus datasource was found.")
        }
        return "/api/datasources/proxy/uid/" + GrafanaClient.pathSegment(uid)
    }

    private func get(_ path: String, query: [URLQueryItem] = []) async throws -> Data {
        try await send(path, method: "GET", query: query, form: nil)
    }

    /// Datasource queries: a Prometheus error body becomes .query.
    private func queryData(_ path: String, method: String, items: [URLQueryItem]) async throws -> Data {
        do {
            if method == "POST" {
                return try await send(path, method: method, query: [], form: items)
            }
            return try await send(path, method: method, query: items, form: nil)
        } catch let GrafanaError.http(code, body) {
            if let object = try? GrafanaClient.jsonObject(Data(body.utf8)),
               (object["status"] as? String) == "error",
               let message = object["error"] as? String {
                throw GrafanaError.query(message)
            }
            // Grafana's own 404 is JSON with a message; one from Prometheus or Loki is not.
            if code == 404, let object = try? GrafanaClient.jsonObject(Data(body.utf8)), object["message"] is String {
                throw GrafanaError.datasourceMissing
            }
            throw GrafanaError.http(code, body)
        }
    }

    private func send(_ path: String, method: String, query: [URLQueryItem], form: [URLQueryItem]?) async throws -> Data {
        guard var parts = URLComponents(url: settings.baseURL, resolvingAgainstBaseURL: false) else {
            throw GrafanaError.badURL
        }
        var basePath: String = parts.percentEncodedPath
        while basePath.hasSuffix("/") {
            basePath.removeLast()
        }
        parts.percentEncodedPath = basePath + path
        if !query.isEmpty {
            parts.percentEncodedQuery = GrafanaClient.formEncode(query)
        }
        guard let url = parts.url else {
            throw GrafanaError.badURL
        }

        var request = URLRequest(url: url)
        request.httpMethod = method
        request.timeoutInterval = GrafanaClient.timeout
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.httpShouldHandleCookies = false
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let items = form {
            request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
            request.httpBody = Data(GrafanaClient.formEncode(items).utf8)
        }

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request, delegate: RedirectGuard())
        } catch let error as URLError where error.code == .cancelled {
            throw CancellationError()
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw GrafanaError.transport(error.localizedDescription)
        }

        guard let http = response as? HTTPURLResponse else {
            throw GrafanaError.transport("No HTTP response.")
        }
        if http.statusCode == 401 || http.statusCode == 403 {
            throw GrafanaError.unauthorized
        }
        guard (200..<300).contains(http.statusCode) else {
            throw GrafanaError.http(http.statusCode, String(decoding: data.prefix(2000), as: UTF8.self))
        }
        return data
    }

    private static let unreserved = CharacterSet(
        charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~"
    )

    private static func pathSegment(_ s: String) -> String {
        s.addingPercentEncoding(withAllowedCharacters: unreserved) ?? ""
    }

    private static func formEncode(_ items: [URLQueryItem]) -> String {
        items.map { item in
            pathSegment(item.name) + "=" + pathSegment(item.value ?? "")
        }.joined(separator: "&")
    }

    private static func unixSeconds(_ date: Date) -> String {
        String(format: "%.3f", date.timeIntervalSince1970)
    }

    private static func unixNanoseconds(_ date: Date) -> String {
        String(Int64(date.timeIntervalSince1970 * 1_000_000_000))
    }
}

/// Keeps the token from following a redirect to another server.
private final class RedirectGuard: NSObject, URLSessionTaskDelegate, Sendable {
    func urlSession(_ session: URLSession,
                    task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest) async -> URLRequest? {
        let old: URL? = task.originalRequest?.url
        let new: URL? = request.url
        let sameHost: Bool = old?.host == new?.host && old?.port == new?.port
        let downgraded: Bool = old?.scheme == "https" && new?.scheme != "https"
        if sameHost && !downgraded {
            return request
        }
        var stripped: URLRequest = request
        stripped.setValue(nil, forHTTPHeaderField: "Authorization")
        return stripped
    }
}
