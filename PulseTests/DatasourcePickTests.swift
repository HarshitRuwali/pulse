import Foundation
import Testing
@testable import Pulse

@MainActor
struct DatasourcePickTests {
    private let found: [DatasourceRef] = [
        DatasourceRef(uid: "prom-a", name: "A", type: "prometheus"),
        DatasourceRef(uid: "prom-b", name: "B", type: "prometheus"),
        DatasourceRef(uid: "logs", name: "Logs", type: "loki"),
    ]

    @Test func savedChoiceIsKeptWhileListed() {
        #expect(AppModel.pick("prom-b", type: "prometheus", from: found) == "prom-b")
    }

    @Test func recreatedDatasourceFallsBackToFirst() {
        #expect(AppModel.pick("prom-gone", type: "prometheus", from: found) == "prom-a")
    }

    @Test func noSavedChoiceTakesFirstOfType() {
        #expect(AppModel.pick(nil, type: "loki", from: found) == "logs")
        #expect(AppModel.pick("logs", type: "prometheus", from: found) == "prom-a")
    }

    @Test func noneOfTypeGivesNil() {
        #expect(AppModel.pick("logs", type: "loki", from: []) == nil)
    }
}
