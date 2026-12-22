import Foundation
import Testing
@testable import Pulse

struct TemplateEngineTests {
    private func variable(
        _ name: String,
        current: [String],
        options: [String] = ["host-a", "host-b"]
    ) -> TemplateVariable {
        TemplateVariable(
            name: name,
            label: nil,
            query: nil,
            options: options,
            current: current,
            includeAll: true,
            multi: true
        )
    }

    private func substitute(_ expr: String, _ variables: [TemplateVariable], step: TimeInterval = 15) -> String {
        TemplateEngine.substitute(expr, variables: variables, range: .hour1, step: step)
    }

    @Test func allThreeSyntaxes() {
        let variables = [variable("host", current: ["host-a"])]
        #expect(substitute("$host ${host} [[host]] ${host:regex}", variables)
            == "host-a host-a host-a host-a")
    }

    @Test func longerNameIsNotCutShort() {
        let variables = [variable("host", current: ["host-a"])]
        #expect(substitute("$hostname", variables) == "$hostname")
    }

    @Test func multipleValuesBecomeAlternation() {
        let variables = [variable("disk", current: ["a.b", "c"], options: ["a.b", "c", "d"])]
        #expect(substitute(#"d=~"$disk""#, variables) == #"d=~"(a\\.b|c)""#)
    }

    @Test func allJoinsEveryOption() {
        let variables = [variable("d", current: ["$__all"], options: ["x", "y"])]
        #expect(substitute("$d", variables) == "(x|y)")
    }

    @Test func allWithoutOptionsMatchesAnything() {
        let variables = [variable("d", current: ["$__all"], options: [])]
        #expect(substitute("$d", variables) == ".*")
    }

    @Test func rateIntervalHasAFloorOfOneMinute() {
        #expect(substitute("[$__rate_interval] $__interval", [], step: 10) == "[60s] 10s")
        #expect(substitute("[$__rate_interval] $__interval", [], step: 60) == "[240s] 60s")
    }

    @Test func rangeInSeconds() {
        #expect(substitute("[$__range] [${__range}]", []) == "[3600s] [3600s]")
    }

    @Test func legendUsesLabels() {
        #expect(TemplateEngine.legend("{{host}} rx", labels: ["host": "nas"]) == "nas rx")
        #expect(TemplateEngine.legend("{{ host }}/{{device}}", labels: ["host": "pi-1", "device": "eth0"]) == "pi-1/eth0")
        #expect(TemplateEngine.legend(nil, labels: [:]) == nil)
        #expect(TemplateEngine.legend("{{missing}}", labels: [:]) == nil)
    }
}
