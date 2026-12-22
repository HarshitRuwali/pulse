import Foundation

/// Hosts this device has seen on a server. A host that stops reporting drops
/// out of Prometheus' lookback window after a few hours; remembering its name
/// keeps it on the Fleet screen as Down until the user forgets it.
enum KnownHosts {
    /// `fetched` plus a Down entry for every remembered name it is missing, by name.
    static func merge(_ fetched: [HostSummary], remembered: Set<String>) -> [HostSummary] {
        let present: Set<String> = Set(fetched.map { $0.name })
        let missing: [HostSummary] = remembered.subtracting(present).map { (name: String) -> HostSummary in
            HostSummary(name: name, isUp: false, isRemembered: true)
        }
        return (fetched + missing).sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    /// Remembered names are kept per server and host label.
    static func scope(_ settings: ConnectionSettings) -> String {
        settings.baseURL.absoluteString + "|" + settings.hostLabel
    }
}
