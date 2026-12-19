import Foundation
import XCTest
@testable import HimawariManage

final class MemoryRuleGroupTests: XCTestCase {
    private func memory(_ id: String, category: String) -> String {
        #"{"memoryId":"\#(id)","revision":1,"text":"text \#(id)","dataClassification":"private","inference":false,"sourceThreadId":null,"sourceRefs":[],"category":"\#(category)","subCategory":null,"status":"active","recordedAt":"2026-10-21T03:00:00.000Z","lastUsedAt":null,"importBatchId":null,"history":[]}"#
    }

    private func rule(_ id: String, source: String?) -> String {
        let source = source.map { #""\#($0)""# } ?? "null"
        return #"{"ruleId":"\#(id)","type":"mail_must_notify","summary":"rule \#(id)","status":"active","enforced":true,"updatedAt":"2026-10-21T03:00:00.000Z","quote":null,"changes":0,"lastUsed":null,"quoteSuperseded":false,"quoteLatestMemoryId":null,"sourceMemoryId":\#(source)}"#
    }

    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    private func label(_ category: String) -> String {
        category == "rule" ? "规矩" : category
    }

    func testARuleAndTheMemoryItWroteShowAsOneRowInTheFirstGroup() throws {
        let memories = try decode([MemoryItem].self, "[\(memory("m1", category: "preference")),\(memory("m2", category: "rule")),\(memory("m3", category: "rule"))]")
        let rules = try decode([RuleSummary].self, "[\(rule("r1", source: "m2"))]")
        let groups = MemoryOrganizer.groups(memories, rules: rules, categoryLabel: label)
        XCTAssertEqual(groups.map(\.label), ["规矩", "preference"])
        XCTAssertEqual(groups[0].items.map(\.id), ["rule:r1", "memory:m3"])
        XCTAssertEqual(groups.flatMap(\.items).filter { $0.memoryId == "m2" }.count, 1)
    }

    func testARuleWhoseMemoryIsNotListedStillShowsUnderTheRulesGroup() throws {
        let memories = try decode([MemoryItem].self, "[\(memory("m1", category: "preference"))]")
        let rules = try decode([RuleSummary].self, "[\(rule("r1", source: "gone")),\(rule("r2", source: nil))]")
        let groups = MemoryOrganizer.groups(memories, rules: rules, categoryLabel: label)
        XCTAssertEqual(groups.map(\.label), ["规矩", "preference"])
        XCTAssertEqual(groups[0].items.map(\.id), ["rule:r1", "rule:r2"])
    }

    func testWithoutAnyRuleOrRuleMemoryThereIsNoRulesGroup() throws {
        let memories = try decode([MemoryItem].self, "[\(memory("m1", category: "preference"))]")
        let groups = MemoryOrganizer.groups(memories, rules: [], categoryLabel: label)
        XCTAssertEqual(groups.map(\.label), ["preference"])
    }

    func testARuleShownOnItsOwnSettingsPageIsLeftOutOfTheMemoryPage() throws {
        let memories = try decode([MemoryItem].self, "[\(memory("m1", category: "rule"))]")
        let rules = try decode([RuleSummary].self, "[\(rule("quiet", source: "m1")),\(rule("r2", source: nil))]")
        let shown = rules.filter { !Set(["quiet"]).contains($0.ruleId) }
        let groups = MemoryOrganizer.groups(memories, rules: shown, categoryLabel: label)
        XCTAssertEqual(groups[0].items.map(\.id), ["memory:m1", "rule:r2"])
    }
}
