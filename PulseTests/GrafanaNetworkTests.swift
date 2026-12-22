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
}
