import Foundation
import XCTest
@testable import HimawariManage

final class MemoryRuleGroupTests: XCTestCase {
    private func memory(_ id: String, category: String) -> String {
        #"{"memoryId":"\#(id)","revision":1,"text":"text \#(id)","dataClassification":"private","inference":false,"sourceThreadId":null,"sourceRefs":[],"category":"\#(category)","subCategory":null,"status":"active","recordedAt":"2026-10-21T03:00:00.000Z","lastUsedAt":null,"importBatchId":null,"history":[]}"#
    }

    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    private func label(_ category: String) -> String {
        category == "rule" ? "规矩" : category
    }

    func testStandingRequestsComeFirstUnderOneHeading() throws {
        let memories = try decode([MemoryItem].self, "[\(memory("m1", category: "preference")),\(memory("m2", category: "rule")),\(memory("m3", category: "rule"))]")
        let groups = MemoryOrganizer.groups(memories, categoryLabel: label)
        XCTAssertEqual(groups.map(\.label), ["规矩", "preference"])
        XCTAssertEqual(groups[0].items.map(\.memoryId), ["m2", "m3"])
    }

    func testWithoutAnyStandingRequestThereIsNoSuchHeading() throws {
        let memories = try decode([MemoryItem].self, "[\(memory("m1", category: "preference"))]")
        XCTAssertEqual(MemoryOrganizer.groups(memories, categoryLabel: label).map(\.label), ["preference"])
    }

    private func placed(_ id: String, _ category: String, group: String? = nil, day: Int = 21, status: String = "active") -> String {
        let sub = group.map { "\"\($0)\"" } ?? "null"
        return #"{"memoryId":"\#(id)","revision":1,"text":"text \#(id)","dataClassification":"private","inference":false,"sourceThreadId":null,"sourceRefs":[],"category":"\#(category)","subCategory":\#(sub),"status":"\#(status)","recordedAt":"2026-10-\#(day)T03:00:00.000Z","lastUsedAt":null,"importBatchId":null,"history":[]}"#
    }

    func testTopicsFollowTheServersOrderWithRulesFirstAndLeaveOutEmptyOnes() throws {
        let memories = try decode([MemoryItem].self, "[\(placed("m1", "health")),\(placed("m2", "identity")),\(placed("m3", "rule")),\(placed("m4", "health")),\(placed("m5", "goal", status: "trashed"))]")
        let topics = MemoryOrganizer.topics(memories)
        XCTAssertEqual(topics.map(\.category), ["rule", "identity", "health"])
        XCTAssertEqual(topics.map(\.items.count), [1, 1, 2])
        XCTAssertEqual(MemoryOrganizer.topics([]), [])
    }

    func testACategoryTheAppDoesNotKnowCountsAsOtherSoTheListStaysBounded() throws {
        let known = ClientCapabilities.memoryCategories
        XCTAssertTrue(known.contains("rule") && known.contains("other"))
        let places = known + (0..<190).map { "new-\($0)" }
        let memories = try decode([MemoryItem].self, "[\(places.enumerated().map { placed("m\($0.offset)", $0.element) }.joined(separator: ","))]")
        let topics = MemoryOrganizer.topics(memories)
        XCTAssertEqual(topics.count, known.count)
        XCTAssertEqual(topics.first { $0.category == "other" }?.items.count, 191)
        XCTAssertEqual(topics.reduce(0) { $0 + $1.items.count }, memories.count)
    }

    func testATopicListsTheNewestFirstAndUngroupedMemoriesBeforeTheGroups() throws {
        let items = try decode([MemoryItem].self, "[\(placed("m1", "preference", group: "饮食", day: 11)),\(placed("m2", "preference", group: " 出行 ", day: 20)),\(placed("m3", "preference", day: 12)),\(placed("m4", "preference", group: "出行", day: 22)),\(placed("m5", "preference", day: 15))]")
        let groups = MemoryOrganizer.groups(inTopic: items)
        XCTAssertEqual(groups.map(\.label), ["", "出行", "饮食"])
        XCTAssertEqual(groups.map { $0.items.map(\.memoryId) }, [["m5", "m3"], ["m4", "m2"], ["m1"]])
    }

    func testSearchingFindsStandingRequestsLikeAnyOtherMemory() throws {
        let hits = try decode([MemorySearchHit].self, #"[{"kind":"rule","memoryId":"m2","text":"回答先给结论","category":"rule","tentative":false,"updatedAt":"2026-10-21T03:00:00.000Z"}]"#)
        XCTAssertEqual(hits.map(\.memoryId), ["m2"])
        XCTAssertEqual(hits.map(\.text), ["回答先给结论"])
    }
}
