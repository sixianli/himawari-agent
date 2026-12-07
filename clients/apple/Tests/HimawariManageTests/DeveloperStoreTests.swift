import Foundation
import XCTest
@testable import HimawariManage

private actor DeveloperServer: DeviceTransport {
    private(set) var periods: [JSONValue] = []
    let status: Int

    init(status: Int) {
        self.status = status
    }

    static let overview = #"""
    {"payload":{"periodDays":7,"periodChoices":[1,7,30],"since":"2026-11-29T00:00:00.000Z","until":"2026-12-06T00:00:00.000Z","timeZone":"Asia/Tokyo","ownerCount":1,"activeOwnerCount":1,"previousActiveOwnerCount":1,
     "tasks":{"total":{"finished":10,"completed":9,"failed":1,"cancelled":0,"open":2},"previousTotal":{"finished":4,"completed":3,"failed":1,"cancelled":0,"open":0},"successRate":0.9,"previousSuccessRate":0.75,
      "bySource":[{"source":"user_message","finished":10,"completed":9,"failed":1,"cancelled":0,"open":2}],
      "daily":[{"date":"2026-12-05","finished":10,"completed":9,"failed":1,"cancelled":0,"open":2}],
      "completedDurationMs":{"count":9,"median":4200,"p95":31000},"truncated":false,"stuck":0},
     "approvals":{"byStatus":[{"status":"approved","count":3}],"approvalRate":1,"medianResponseMs":12000},
     "models":[{"provider":"magpie","model":"group/himawari-main","calls":40,"inputTokens":120000,"outputTokens":8000,"cacheReadTokens":90000,"cacheHitRate":0.75,"estimatedCostUsd":0.0123,"byPurpose":[{"purpose":"chat","calls":40}]},
               {"provider":"other","model":"not-configured","calls":1,"inputTokens":500,"outputTokens":10,"cacheReadTokens":0,"cacheHitRate":null,"estimatedCostUsd":null,"byPurpose":[{"purpose":"memory-capture","calls":1}]}],
     "actions":{"byTool":[{"tool":"gmail.send","total":2,"byState":[{"state":"done","count":2}]}],"byUndo":[{"undo":"program","count":2}]},
     "proposals":{"byOutcome":[{"outcome":"accepted","count":1}],"byRating":[{"rating":"useful","count":1}]},
     "conditionTasks":{"byStatus":[{"status":"waiting","count":1}],"byCreator":[{"createdBy":"owner","count":1}],"metCount":0},
     "speed":{"firstText":{"count":9,"median":1800,"p95":5200},"previousFirstText":null},
     "tools":[{"tool":"web_search","calls":12,"failed":1,"notDispatched":0,"unresolved":0,"duration":null}],
     "quality":{"costPerCompletedTaskUsd":0.0042,"previousCostPerCompletedTaskUsd":null,"toolCallsPerTask":{"count":5,"median":2,"p95":7},"ownerStops":{"finished":5,"stopped":1,"rate":0.2},"memoryUndo":{"batches":5,"undone":0,"rate":0}},
     "cache":{"floor":0.85,"drop":0.05,"hitRate":0.42,"previousHitRate":null,"unreportedCalls":1,"daily":[{"date":"2026-12-05","provider":"magpie","model":"himawari-main","calls":3,"inputTokens":9000,"cacheReadTokens":3780,"hitRate":0.42}],"releases":[{"release":"2026-12-04-bbb2222","startedAt":"2026-12-04T20:00:00.000Z","date":"2026-12-05"}],"byRelease":[{"release":"2026-12-04-bbb2222","calls":3,"inputTokens":9000,"cacheReadTokens":3780,"hitRate":0.42,"dropped":false,"misses":[{"cause":"tools_changed","count":2,"missedTokens":5000}]}],"misses":[{"cause":"tools_changed","count":2,"missedTokens":5000}]},
     "memory":{"active":321,"changes":[{"kind":"created","count":4}],"retired":1,"batches":[{"kind":"dream","status":"completed","undone":false,"count":5,"created":4,"updated":1,"trashed":0}]}}}
    """#

    nonisolated func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        let body = try JSONDecoder().decode([String: JSONValue].self, from: json)
        return await answer(body)
    }

    private func answer(_ body: [String: JSONValue]) -> DeviceResponse {
        guard case .object(let payload)? = body["payload"], let period = payload["periodDays"] else {
            return DeviceResponse(status: 400, body: Data())
        }
        periods.append(period)
        if status != 200 {
            return DeviceResponse(status: status, body: Data(#"{"error":{"code":"PORT_OPERATION_NOT_INSTALLED"}}"#.utf8))
        }
        return DeviceResponse(status: 200, body: Data(Self.overview.utf8))
    }
}

@MainActor
final class DeveloperStoreTests: XCTestCase {
    private func store(_ server: DeveloperServer) -> DeveloperStore {
        DeveloperStore(gateway: ManageGateway(transport: server, makeIdentifier: { "0123456789abcdef0123" }))
    }

    func testAnOperatorInstanceConfirmsTheEntryAndLetsTheServerPickTheFirstPeriod() async {
        let server = DeveloperServer(status: 200)
        let developer = store(server)
        await developer.load()
        XCTAssertTrue(developer.confirmed)
        guard let overview = developer.overview else { return XCTFail("expected an overview") }
        XCTAssertEqual(overview.periodChoices, [1, 7, 30])
        XCTAssertEqual(overview.tasks.total.finished, 10)
        XCTAssertEqual(overview.approvals.byStatus.map(\.name), ["approved"])
        XCTAssertEqual(overview.proposals.byRating.map(\.name), ["useful"])
        XCTAssertEqual(overview.estimatedCostUsd, 0.0123)
        XCTAssertEqual(overview.unpricedModels.map(\.model), ["not-configured"])
        XCTAssertEqual(overview.speed.firstText?.median, 1800)
        XCTAssertNil(overview.speed.previousFirstText)
        XCTAssertEqual(overview.quality.costPerCompletedTaskUsd, 0.0042)
        XCTAssertNil(overview.quality.previousCostPerCompletedTaskUsd)
        XCTAssertEqual(overview.quality.toolCallsPerTask?.median, 2)
        XCTAssertEqual(overview.quality.ownerStops.stopped, 1)
        XCTAssertEqual(overview.quality.memoryUndo.rate, 0)
        XCTAssertEqual(overview.tools.map(\.tool), ["web_search"])
        XCTAssertEqual(overview.memory.changes.map(\.name), ["created"])
        XCTAssertEqual(overview.memory.retired, 1)
        XCTAssertEqual(overview.cache.misses.map(\.cause), ["tools_changed"])
        XCTAssertTrue(overview.cache.belowFloor(overview.cache.hitRate))
        XCTAssertEqual(overview.cache.drop, 0.05)
        XCTAssertEqual(overview.cache.byRelease.map(\.dropped), [false])
        XCTAssertFalse(overview.cache.belowFloor(nil))
        XCTAssertEqual(M.developerReleaseName("2026-12-04-bbb2222abcdef"), "12-04 bbb2222")
        XCTAssertNotEqual(M.developerCacheCause("tools_changed"), "tools_changed")
        XCTAssertEqual(M.developerCacheCause("a_new_cause"), "a_new_cause")
        let firstPeriod = await server.periods.first
        XCTAssertEqual(firstPeriod, JSONValue.null)
        await developer.choose(periodDays: 30)
        let chosen = await server.periods.last
        XCTAssertEqual(chosen, JSONValue.number(30))
    }

    func testAnInstanceWithoutTheOperationHidesTheEntry() async {
        let developer = store(DeveloperServer(status: 501))
        await developer.load()
        XCTAssertFalse(developer.confirmed)
        XCTAssertEqual(developer.phase, .unsupported)
    }

    func testAServerErrorIsAFailureNotAMissingEntry() async {
        let developer = store(DeveloperServer(status: 503))
        await developer.load()
        XCTAssertFalse(developer.confirmed)
        XCTAssertEqual(developer.phase, .failed)
    }
}
