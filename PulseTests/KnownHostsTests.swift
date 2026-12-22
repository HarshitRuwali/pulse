import Foundation
import Testing
@testable import Pulse

struct KnownHostsTests {
    @Test func missingRememberedHostIsListedDown() {
        let fetched = [HostSummary(name: "host-b", isUp: true)]
        let merged = KnownHosts.merge(fetched, remembered: ["host-a", "host-b"])
        #expect(merged.map(\.name) == ["host-a", "host-b"])
        #expect(merged[0].isUp == false)
        #expect(merged[0].isRemembered == true)
        #expect(merged[1].isUp == true)
        #expect(merged[1].isRemembered == false)
    }

    @Test func fetchedHostsWinOverRemembered() {
        let fetched = [HostSummary(name: "host-a", isUp: false, cpuPercent: 5)]
        let merged = KnownHosts.merge(fetched, remembered: ["host-a"])
        #expect(merged.count == 1)
        #expect(merged[0].cpuPercent == 5)
        #expect(merged[0].isRemembered == false)
    }

    @Test func scopeSeparatesServersAndLabels() throws {
        let url = try #require(URL(string: "https://grafana.example.com"))
        let other = try #require(URL(string: "https://grafana.example.org"))
        let a = ConnectionSettings(baseURL: url, hostLabel: "host")
        let b = ConnectionSettings(baseURL: url, hostLabel: "instance")
        let c = ConnectionSettings(baseURL: other, hostLabel: "host")
        #expect(Set([KnownHosts.scope(a), KnownHosts.scope(b), KnownHosts.scope(c)]).count == 3)
    }
}
