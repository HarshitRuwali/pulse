import Foundation
import Testing
@testable import Pulse

/// Answers and records requests, keyed by host so tests can run in parallel.
final class StubRegistry: @unchecked Sendable {
    static let shared = StubRegistry()

    typealias Handler = @Sendable (URLRequest) -> (Int, String)

    private let lock = NSLock()
    private var handlers: [String: Handler] = [:]
    private var recorded: [String: [URLRequest]] = [:]

    func register(_ host: String, _ handler: @escaping Handler) {
        lock.lock()
        defer { lock.unlock() }
        handlers[host] = handler
        recorded[host] = []
    }

    func answer(_ request: URLRequest) -> (Int, String) {
        let host: String = request.url?.host ?? ""
        lock.lock()
        recorded[host, default: []].append(request)
        let handler: Handler? = handlers[host]
        lock.unlock()
        return handler?(request) ?? (500, "no stub")
    }

    func requests(_ host: String) -> [URLRequest] {
        lock.lock()
        defer { lock.unlock() }
        return recorded[host] ?? []
    }
}

final class StubURLProtocol: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let answer: (Int, String) = StubRegistry.shared.answer(request)
        guard let url = request.url,
              let response = HTTPURLResponse(url: url, statusCode: answer.0,
                                             httpVersion: "HTTP/1.1", headerFields: nil)
        else {
            client?.urlProtocol(self, didFailWithError: URLError(.badURL))
            return
        }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(answer.1.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

private let testToken: String = "example-token"

/// The form field `name` of a POST, read from the body stream URLProtocol hands over.
private func formValue(_ name: String, in request: URLRequest) -> String? {
    var body: Data = request.httpBody ?? Data()
    if body.isEmpty, let stream = request.httpBodyStream {
        stream.open()
        defer { stream.close() }
        var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let count: Int = stream.read(&buffer, maxLength: buffer.count)
            if count <= 0 { break }
            body.append(buffer, count: count)
        }
    }
    var parts = URLComponents()
    parts.percentEncodedQuery = String(decoding: body, as: UTF8.self)
    return parts.queryItems?.first(where: { $0.name == name })?.value
}

private func vector(_ samples: [(String, String)]) -> String {
    let results: String = samples.map { sample in
        "{\"metric\":{\"host\":\"\(sample.0)\"},\"value\":[1700000000,\"\(sample.1)\"]}"
    }.joined(separator: ",")
    return "{\"status\":\"success\",\"data\":{\"resultType\":\"vector\",\"result\":[\(results)]}}"
}

private func stubClient(_ host: String) throws -> GrafanaClient {
    let url: URL = try #require(URL(string: "https://\(host)/grafana"))
    let configuration = URLSessionConfiguration.ephemeral
    configuration.protocolClasses = [StubURLProtocol.self]
    let settings = ConnectionSettings(baseURL: url, hostLabel: "host",
                                      prometheusUID: "example-prom", lokiUID: "example-loki")
    return GrafanaClient(settings: settings, token: testToken, session: URLSession(configuration: configuration))
}

struct GrafanaNetworkTests {
    @Test func bearerHeaderAndNoTokenInURL() async throws {
        let host = "auth.example.com"
        StubRegistry.shared.register(host) { request in
            if request.url?.path.hasSuffix("/api/health") == true {
                return (200, "{\"version\":\"11.0.0\"}")
            }
            return (200, "[]")
        }
        let version = try await stubClient(host).checkConnection()
        #expect(version == "11.0.0")

        let requests = StubRegistry.shared.requests(host)
        #expect(requests.count == 2)
        for request in requests {
            #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer " + testToken)
            #expect(request.url?.absoluteString.contains(testToken) == false)
            #expect(request.url?.path.hasPrefix("/grafana/api/") == true)
        }
    }

    @Test func unauthorized() async throws {
        let host = "denied.example.com"
        StubRegistry.shared.register(host) { _ in (401, "{}") }
        let client = try stubClient(host)
        await #expect(throws: GrafanaError.unauthorized) {
            try await client.alerts()
        }
    }

    @Test func prometheusErrorBodyBecomesQueryError() async throws {
        let host = "badquery.example.com"
        StubRegistry.shared.register(host) { _ in (400, "{\"status\":\"error\",\"error\":\"bad query\"}") }
        let client = try stubClient(host)
        await #expect(throws: GrafanaError.query("bad query")) {
            try await client.promInstant("up{", at: nil)
        }
    }

    @Test func missingDatasourceIsNamedAsSuch() async throws {
        let host = "gone.example.com"
        StubRegistry.shared.register(host) { _ in (404, "{\"message\":\"Data source not found\"}") }
        let client = try stubClient(host)
        await #expect(throws: GrafanaError.datasourceMissing) {
            try await client.promInstant("up", at: nil)
        }
    }

    @Test func plainNotFoundStaysAnHTTPError() async throws {
        let host = "plain404.example.com"
        StubRegistry.shared.register(host) { _ in (404, "404 page not found") }
        let client = try stubClient(host)
        await #expect(throws: GrafanaError.http(404, "404 page not found")) {
            try await client.promInstant("up", at: nil)
        }
    }

    @Test func datasourcesFallBackToFrontendSettings() async throws {
        let host = "viewer.example.com"
        StubRegistry.shared.register(host) { request in
            if request.url?.path.hasSuffix("/api/datasources") == true {
                return (403, "{}")
            }
            return (200, "{\"datasources\":{\"Metrics\":{\"uid\":\"example-prom\",\"type\":\"prometheus\"}}}")
        }
        let found = try await stubClient(host).discoverDatasources()
        #expect(found.map { $0.uid } == ["example-prom"])
        #expect(StubRegistry.shared.requests(host).last?.url?.path == "/grafana/api/frontend/settings")
    }

    @Test func hostUpNeedsNodeExporterAndOneLiveTarget() async throws {
        let host = "fleet.example.com"
        StubRegistry.shared.register(host) { request in
            let query: String = formValue("query", in: request) ?? ""
            if query.contains("max_over_time(node_uname_info") && !query.contains("nodename") {
                return (200, vector([("host-a", "1"), ("host-b", "1"), ("host-c", "1")]))
            }
            if query == "max by (host) (node_uname_info)" {
                return (200, vector([("host-a", "1"), ("host-b", "1")]))
            }
            if query == #"max by (host) (up{host!=""})"# {
                // Any other up query gets no answer, which would leave host-b up.
                return (200, vector([("host-a", "1"), ("host-b", "0"), ("host-c", "0")]))
            }
            return (200, vector([]))
        }
        let hosts = try await stubClient(host).hosts()
        #expect(hosts.map(\.name) == ["host-a", "host-b", "host-c"])
        #expect(hosts.map(\.isUp) == [true, false, false])
    }
}
