import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import HimawariCore

@Suite struct UnavailableModelsTests {
    private let listJSON = """
    {
      "defaultRef": "claude-2/sonnet",
      "options": [
        {"ref": "claude-2/sonnet", "name": "Sonnet", "provider": "claude-2", "thinkingLevels": ["off", "high"]},
        {"ref": "opencode-go/deepseek", "name": "DeepSeek", "provider": "opencode-go", "thinkingLevels": ["off"],
         "unavailable": {"provider": "opencode-go", "reason": "refused", "httpStatus": 403,
           "detail": "Your subscription has ended. Renew at https://opencode.ai/console to continue.",
           "foundAt": "2026-12-19T01:36:12.345Z", "checkedAt": "2026-12-19T02:00:00Z"}},
        {"ref": "opencode-go/glm", "name": "GLM", "provider": "opencode-go", "thinkingLevels": ["off"],
         "unavailable": {"provider": "opencode-go", "reason": "refused", "httpStatus": 403, "detail": "subscription has ended",
           "foundAt": "2026-12-19T01:36:12Z", "checkedAt": "2026-12-19T02:00:00Z"}},
        {"ref": "qwen/old", "name": "Old", "provider": "qwen", "thinkingLevels": ["off"],
         "unavailable": {"provider": "qwen", "reason": "gone", "httpStatus": 410, "detail": "model retired",
           "foundAt": "2026-12-19T01:40:00Z", "checkedAt": "2026-12-19T01:40:00Z"}}
      ]
    }
    """

    @Test func refusedModelsAreSplitFromUsableOnesAndGroupedByProviderInListOrder() throws {
        let models = try JSONDecoder().decode(ChatModels.self, from: Data(listJSON.utf8))
        #expect(models.usable.map(\.ref) == ["claude-2/sonnet"])
        let groups = models.refusedByProvider
        #expect(groups.map(\.provider) == ["opencode-go", "qwen"])
        #expect(groups[0].models.map(\.ref) == ["opencode-go/deepseek", "opencode-go/glm"])
        #expect(groups[1].models.first?.unavailable?.reason == .gone)
    }

    @Test func providerWordsGiveTheHandlingLinkAndBothTimeFormatsParse() throws {
        let models = try JSONDecoder().decode(ChatModels.self, from: Data(listJSON.utf8))
        let deepseek = try #require(models.options[1].unavailable)
        #expect(deepseek.link?.absoluteString == "https://opencode.ai/console")
        #expect(deepseek.reason == .refused)
        #expect(deepseek.foundDate != nil)
        #expect(deepseek.checkedDate != nil)
        #expect(models.options[2].unavailable?.link == nil)
    }

    @Test func aListWithNothingRefusedHasNoRefusedGroup() throws {
        let models = ChatModels(defaultRef: "a", options: [
            ChatModel(ref: "a", name: "A", provider: "p", thinkingLevels: []),
        ])
        #expect(models.refusedByProvider.isEmpty)
        #expect(models.usable.map(\.ref) == ["a"])
    }

    @Test func theServersReasonIsReadAndAnUnknownOneCountsAsRefused() throws {
        let words = [#""key_rejected""#, #""quota_exceeded""#, #""refused""#, #""gone""#, #""something_new""#]
        let reasons = try words.map { try JSONDecoder().decode(ModelRefusal.self, from: Data($0.utf8)) }
        #expect(reasons == [.keyRejected, .quotaExceeded, .refused, .gone, .refused])
    }

    @Test func theLastSubstitutionRecordOfARunIsRead() throws {
        let text = #"{"chosenModelRef":"opencode-go/deepseek","chosenModelName":"DeepSeek","modelRef":"claude-2/sonnet","modelName":"Sonnet","provider":"claude-2","reason":"quota_exceeded","httpStatus":400}"#
        let records = [
            record(1, name: "runtime.turn_started", text: ""),
            record(2, name: ModelSubstitution.recordName, text: text),
        ]
        let substitution = try #require(ModelSubstitution.last(in: records))
        #expect(substitution.chosenModelName == "DeepSeek")
        #expect(substitution.modelName == "Sonnet")
        #expect(substitution.reason == .quotaExceeded)
    }

    @Test func aRunWithoutSubstitutionShowsNoLine() {
        #expect(ModelSubstitution.last(in: [record(1, name: "runtime.turn_started", text: "")]) == nil)
        #expect(ModelSubstitution.last(in: [record(1, name: ModelSubstitution.recordName, text: "not json")]) == nil)
    }

    private func record(_ sequence: Int, name: String, text: String) -> ExecutionRecord {
        ExecutionRecord(id: "s\(sequence)", sequence: sequence, itemId: "s\(sequence)", kind: .status, phase: .updated, name: name, text: text, occurredAt: Date(timeIntervalSince1970: 1_800_000_000 + Double(sequence)))
    }
}
