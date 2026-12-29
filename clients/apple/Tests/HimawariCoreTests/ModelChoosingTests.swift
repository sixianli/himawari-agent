import Foundation
import HimawariCore
import Testing

@Suite struct ModelChoosingTests {
    private func model(_ provider: String, _ name: String, levels: [String] = ["low", "high", "max"], automatic: Bool? = nil, refused: Bool = false) -> ChatModel {
        ChatModel(
            ref: "\(provider)/\(name)", name: name, provider: provider, thinkingLevels: levels, automatic: automatic,
            unavailable: refused ? .init(provider: provider, reason: .refused, httpStatus: 403, detail: "", foundAt: "2026-12-24T01:00:00Z", checkedAt: "2026-12-24T01:00:00Z") : nil
        )
    }

    private var listed: ChatModels {
        ChatModels(defaultRef: "group/himawari-main", options: [
            model("group", "himawari-main", automatic: true),
            model("claude-2", "claude-haiku-5-5"),
            model("opencode-go", "deepseek-v4.1-flash"),
            model("claude-2", "claude-sonnet-5-5"),
            model("opencode-go", "glm-5.3-flash"),
            model("opencode-go", "kimi-flash", refused: true),
        ])
    }

    private func found(_ query: String) -> [String] {
        listed.found(query) { $0.automatic == true ? "自动" : $0.name }.flatMap(\.models).map(\.name)
    }

    @Test func usableModelsAreGroupedByProviderWithAutomaticAloneOnTop() {
        #expect(listed.usableGroups.map(\.provider) == [nil, "claude-2", "opencode-go"])
        #expect(listed.usableGroups.map { $0.models.map(\.name) } == [
            ["himawari-main"], ["claude-haiku-5-5", "claude-sonnet-5-5"], ["deepseek-v4.1-flash", "glm-5.3-flash"],
        ])
    }

    @Test func searchReadsNameAndProviderWithoutCaringAboutCaseOrPunctuation() {
        #expect(found("flash") == ["deepseek-v4.1-flash", "glm-5.3-flash", "kimi-flash"])
        #expect(found("DeepSeek V4.1") == ["deepseek-v4.1-flash"])
        #expect(found("glm53") == ["glm-5.3-flash"])
        #expect(found("ｆｌａｓｈ glm") == ["glm-5.3-flash"])
        #expect(found("claude2 haiku") == ["claude-haiku-5-5"])
        #expect(found("自动") == ["himawari-main"])
    }

    @Test func searchFindsNothingWhenAWordMatchesNoModel() {
        #expect(found("flash gemini").isEmpty)
        #expect(found("自动 flash").isEmpty)
    }

    @Test func refusedModelsComeAfterTheOnesThatWork() {
        let models = ChatModels(defaultRef: "a", options: [model("p", "a-flash", refused: true), model("p", "b-flash")])
        #expect(models.found("flash") { $0.name }.flatMap(\.models).map(\.name) == ["b-flash", "a-flash"])
    }

    @Test func aModelWithoutTheLevelTakesTheHighestOneNotAboveItOrItsLowest() {
        #expect(model("p", "m").closestThinkingLevel(to: "high") == "high")
        #expect(model("p", "m").closestThinkingLevel(to: "xhigh") == "high")
        #expect(model("p", "m").closestThinkingLevel(to: "medium") == "low")
        #expect(model("p", "m").closestThinkingLevel(to: "off") == "low")
        #expect(model("p", "m", levels: ["max"]).closestThinkingLevel(to: "low") == "max")
        #expect(model("p", "m", levels: ["max", "low"]).closestThinkingLevel(to: "high") == "low")
    }

    @Test func automaticStaysAutomaticAndAModelThatCannotBeSetHasNoLevel() {
        #expect(model("p", "m").closestThinkingLevel(to: nil) == nil)
        #expect(model("p", "m", levels: ["off"]).closestThinkingLevel(to: "high") == nil)
        #expect(!model("p", "m", levels: []).canSetThinking)
        #expect(!model("p", "m", levels: ["off"]).canSetThinking)
        #expect(model("p", "m", levels: ["max"]).canSetThinking)
    }
}
