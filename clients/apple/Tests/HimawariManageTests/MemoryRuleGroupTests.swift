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

    func testSearchingFindsStandingRequestsLikeAnyOtherMemory() throws {
        let hits = try decode([MemorySearchHit].self, #"[{"kind":"rule","memoryId":"m2","text":"回答先给结论","category":"rule","tentative":false,"updatedAt":"2026-10-21T03:00:00.000Z"}]"#)
        XCTAssertEqual(hits.map(\.memoryId), ["m2"])
        XCTAssertEqual(hits.map(\.text), ["回答先给结论"])
    }
}
