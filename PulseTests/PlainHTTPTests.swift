import Foundation
import Testing
@testable import Pulse

@MainActor
struct PlainHTTPTests {
    @Test func localHostsMayUseHTTP() {
        for host in ["192.0.2.10", "[2001:db8::1]", "2001:db8::1", "grafana", "grafana.local", "Grafana.Local."] {
            #expect(AppModel.allowsPlainHTTP(host: host), "\(host)")
        }
    }

    @Test func qualifiedNamesNeedHTTPS() {
        for host in ["grafana.example.com", "host-a.example.net", "", "example.localhost"] {
            #expect(!AppModel.allowsPlainHTTP(host: host), "\(host)")
        }
    }
}
