import Foundation
import Network
import Observation

/// App-wide state: the connection settings and the API the views talk to.
@MainActor @Observable final class AppModel {
    var settings: ConnectionSettings? {
        didSet {
            guard !isPreview, settings != oldValue else { return }
            persistSettings()
            rebuildAPI()
            knownHosts = AppModel.loadKnownHosts(for: settings)
        }
    }

    /// Replaced on every connect, settings change and sign out.
    private(set) var api: any GrafanaAPI {
        didSet { connectionID &+= 1 }
    }

    /// Changes whenever `api` does. Screens key on it so nothing from the
    /// previous server (lists, open hosts or dashboards, running loads) survives.
    private(set) var connectionID: Int = 0

    var isConfigured: Bool { settings != nil }

    /// Host names seen on the current server and host label (see KnownHosts).
    private(set) var knownHosts: Set<String> = []

    /// Seconds between refreshes of a visible screen.
    var refreshInterval: TimeInterval {
        didSet {
            guard !isPreview else { return }
            UserDefaults.standard.set(refreshInterval, forKey: AppModel.refreshKey)
        }
    }

    /// Light, dark or the system's choice. Kept on sign out, like the refresh interval.
    var appearance: Appearance {
        didSet {
            guard !isPreview else { return }
            UserDefaults.standard.set(appearance.rawValue, forKey: AppModel.appearanceKey)
        }
    }

    private let isPreview: Bool
    private var token: String
    /// Bumped by every connect and sign out. A connect whose number is no longer
    /// current when its network calls return saves nothing.
    private var attempt: Int = 0

    private static let settingsKey: String = "connectionSettings"
    private static let refreshKey: String = "refreshInterval"
    private static let appearanceKey: String = "appearance"
    private static let knownHostsKey: String = "knownHosts"
    private static let defaultRefresh: TimeInterval = 30

    init() {
        let defaults = UserDefaults.standard
        let storedToken: String = TokenStore.load() ?? ""
        var storedSettings: ConnectionSettings? = nil
        if !storedToken.isEmpty, let data = defaults.data(forKey: AppModel.settingsKey) {
            storedSettings = try? JSONDecoder().decode(ConnectionSettings.self, from: data)
        }
        let storedRefresh: Double = defaults.double(forKey: AppModel.refreshKey)

        self.isPreview = false
        self.token = storedToken
        if let stored = storedSettings {
            self.api = GrafanaClient(settings: stored, token: storedToken)
        } else {
            self.api = NotConfiguredAPI()
        }
        self.refreshInterval = storedRefresh > 0 ? storedRefresh : AppModel.defaultRefresh
        self.appearance = defaults.string(forKey: AppModel.appearanceKey).flatMap(Appearance.init) ?? .system
        self.settings = storedSettings
        self.knownHosts = AppModel.loadKnownHosts(for: storedSettings)
    }

    /// Configured and in memory only, for previews. Nothing is read or written.
    init(preview api: any GrafanaAPI) {
        self.isPreview = true
        self.token = ""
        self.api = api
        self.refreshInterval = AppModel.defaultRefresh
        self.appearance = .system
        self.settings = URL(string: "https://grafana.example.com").map { url in
            ConnectionSettings(baseURL: url, hostLabel: "host",
                               prometheusUID: "preview-prom", lokiUID: "preview-loki")
        }
    }

    /// Validates by calling checkConnection(), discovers datasources when the UIDs are nil,
    /// then saves settings (UserDefaults) and token (Keychain). Returns the Grafana version.
    /// An empty token reuses the saved one, but only for the same address.
    func connect(baseURL: URL, token: String, hostLabel: String) async throws -> String {
        attempt &+= 1
        let myAttempt: Int = attempt
        let url: URL = try AppModel.normalize(baseURL)
        if url.scheme == "http", !AppModel.allowsPlainHTTP(host: url.host() ?? "") {
            throw GrafanaError.insecureHost
        }
        let sameServer: Bool = settings?.baseURL == url

        var newToken: String = token.trimmingCharacters(in: .whitespacesAndNewlines)
        if newToken.isEmpty && sameServer {
            newToken = self.token
        }
        if newToken.isEmpty {
            throw GrafanaError.unauthorized
        }

        var label: String = hostLabel.trimmingCharacters(in: .whitespacesAndNewlines)
        if label.isEmpty {
            label = "host"
        }
        guard AppModel.isValidLabelName(label) else {
            throw GrafanaError.query("The host label may only use letters, digits and underscores.")
        }

        var candidate = ConnectionSettings(baseURL: url, hostLabel: label)
        if sameServer {
            candidate.prometheusUID = settings?.prometheusUID
            candidate.lokiUID = settings?.lokiUID
        }

        let probe = GrafanaClient(settings: candidate, token: newToken)
        let version: String = try await probe.checkConnection()
        try checkCurrent(myAttempt)

        // Always rediscover: a saved UID is kept only while Grafana still lists
        // it, so a recreated datasource does not leave the app on a dead UID.
        do {
            let found: [DatasourceRef] = try await probe.discoverDatasources()
            try checkCurrent(myAttempt)
            candidate.prometheusUID = AppModel.pick(candidate.prometheusUID, type: "prometheus", from: found)
            candidate.lokiUID = AppModel.pick(candidate.lokiUID, type: "loki", from: found)
        } catch is GrafanaError where candidate.prometheusUID != nil {
            // Discovery failed but there is a saved choice: keep it.
        }
        try checkCurrent(myAttempt)

        if !isPreview {
            try TokenStore.save(newToken)
        }
        self.token = newToken
        self.settings = candidate
        // Set explicitly: a new token with unchanged settings must still take effect.
        self.api = GrafanaClient(settings: candidate, token: newToken)
        return version
    }

    /// Uses this datasource for its kind (Prometheus or Loki) from now on.
    func useDatasource(_ source: DatasourceRef) {
        guard var current = settings else { return }
        switch source.type {
        case "prometheus": current.prometheusUID = source.uid
        case "loki": current.lokiUID = source.uid
        default: return
        }
        settings = current
    }

    /// The saved UID when Grafana still lists it, else the first of that type.
    static func pick(_ saved: String?, type: String, from found: [DatasourceRef]) -> String? {
        let ofType: [DatasourceRef] = found.filter { $0.type == type }
        if let saved, ofType.contains(where: { $0.uid == saved }) {
            return saved
        }
        return ofType.first?.uid
    }

    /// Clears the token and settings.
    func signOut() {
        attempt &+= 1
        if !isPreview {
            TokenStore.delete()
            UserDefaults.standard.removeObject(forKey: AppModel.settingsKey)
            UserDefaults.standard.removeObject(forKey: AppModel.knownHostsKey)
        }
        token = ""
        settings = nil
        api = NotConfiguredAPI()
    }

    /// Remembers the fetched names and adds remembered hosts that are missing as Down.
    /// `source` is the settings the hosts were fetched with; for any other server
    /// the hosts are returned unchanged and nothing is remembered.
    func withKnownHosts(_ fetched: [HostSummary], fetchedWith source: ConnectionSettings?) -> [HostSummary] {
        guard let current = settings, current == source else { return fetched }
        let names: Set<String> = Set(fetched.map { $0.name })
        if !names.isSubset(of: knownHosts) {
            knownHosts.formUnion(names)
            persistKnownHosts()
        }
        return KnownHosts.merge(fetched, remembered: knownHosts)
    }

    /// Stops listing a host that no longer reports. It comes back if it reports again.
    func forgetHost(_ name: String) {
        guard knownHosts.remove(name) != nil else { return }
        persistKnownHosts()
    }

    private func persistKnownHosts() {
        guard !isPreview, let current = settings else { return }
        let defaults = UserDefaults.standard
        var all: [String: [String]] = (defaults.dictionary(forKey: AppModel.knownHostsKey) as? [String: [String]]) ?? [:]
        all[KnownHosts.scope(current)] = knownHosts.sorted()
        defaults.set(all, forKey: AppModel.knownHostsKey)
    }

    private static func loadKnownHosts(for settings: ConnectionSettings?) -> Set<String> {
        guard let current = settings,
              let all = UserDefaults.standard.dictionary(forKey: knownHostsKey) as? [String: [String]],
              let names = all[KnownHosts.scope(current)]
        else { return [] }
        return Set(names)
    }

    /// Throws when sign out or a newer connect has happened since `mine` began.
    private func checkCurrent(_ mine: Int) throws {
        if mine != attempt {
            throw CancellationError()
        }
    }

    private func persistSettings() {
        let defaults = UserDefaults.standard
        if let current = settings, let data = try? JSONEncoder().encode(current) {
            defaults.set(data, forKey: AppModel.settingsKey)
        } else {
            defaults.removeObject(forKey: AppModel.settingsKey)
        }
    }

    private func rebuildAPI() {
        if let current = settings, !token.isEmpty {
            api = GrafanaClient(settings: current, token: token)
        } else {
            api = NotConfiguredAPI()
        }
    }

    /// Adds https when no scheme was typed, drops trailing slashes, query, fragment and userinfo.
    private static func normalize(_ url: URL) throws -> URL {
        var text: String = url.absoluteString.trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.contains("://") {
            text = "https://" + text
        }
        guard var parts = URLComponents(string: text),
              let scheme = parts.scheme?.lowercased(),
              scheme == "http" || scheme == "https",
              let host = parts.host, !host.isEmpty
        else {
            throw GrafanaError.badURL
        }
        parts.scheme = scheme
        parts.user = nil
        parts.password = nil
        parts.query = nil
        parts.fragment = nil
        var path: String = parts.percentEncodedPath
        while path.hasSuffix("/") {
            path.removeLast()
        }
        parts.percentEncodedPath = path
        guard let result = parts.url else {
            throw GrafanaError.badURL
        }
        return result
    }

    /// Hosts App Transport Security lets the app reach over plain http, given
    /// NSAllowsLocalNetworking in Info.plist: IP addresses, unqualified names
    /// and .local names. Any other name needs https.
    static func allowsPlainHTTP(host: String) -> Bool {
        var name: String = host.lowercased()
        if name.hasPrefix("[") && name.hasSuffix("]") {
            name = String(name.dropFirst().dropLast())
        }
        if name.hasSuffix(".") {
            name.removeLast()
        }
        if name.isEmpty { return false }
        if IPv4Address(name) != nil || IPv6Address(name) != nil { return true }
        return !name.contains(".") || name.hasSuffix(".local")
    }

    private static func isValidLabelName(_ name: String) -> Bool {
        let pattern: String = "^[A-Za-z_][A-Za-z0-9_]*$"
        return name.range(of: pattern, options: .regularExpression) != nil
    }
}

/// Stands in until a connection is set up.
private struct NotConfiguredAPI: GrafanaAPI {
    func checkConnection() async throws -> String { throw GrafanaError.notConfigured }
    func discoverDatasources() async throws -> [DatasourceRef] { throw GrafanaError.notConfigured }
    func hosts() async throws -> [HostSummary] { throw GrafanaError.notConfigured }
    func promInstant(_ query: String, at: Date?) async throws -> [Sample] { throw GrafanaError.notConfigured }
    func promRange(_ query: String, start: Date, end: Date, step: TimeInterval) async throws -> [Series] {
        throw GrafanaError.notConfigured
    }
    func promLabelValues(label: String, match: String?) async throws -> [String] { throw GrafanaError.notConfigured }
    func lokiRange(_ query: String, start: Date, end: Date, limit: Int) async throws -> [LogLine] {
        throw GrafanaError.notConfigured
    }
    func alerts() async throws -> [AlertInstance] { throw GrafanaError.notConfigured }
    func searchDashboards(query: String?) async throws -> [DashboardRef] { throw GrafanaError.notConfigured }
    func dashboard(uid: String) async throws -> Dashboard { throw GrafanaError.notConfigured }
}
