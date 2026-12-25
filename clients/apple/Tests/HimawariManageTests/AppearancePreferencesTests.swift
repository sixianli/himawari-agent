import Foundation
import HimawariDesign
import SwiftUI
import XCTest

@MainActor
final class AppearancePreferencesTests: XCTestCase {
    private func makeDefaults() -> UserDefaults {
        let name = "appearance-tests-\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: name)!
        defaults.removePersistentDomain(forName: name)
        return defaults
    }

    func testDefaultsFollowSystemAndDefaultBubble() {
        let preferences = AppearancePreferences(defaults: makeDefaults())
        XCTAssertEqual(preferences.appearance, .system)
        XCTAssertNil(preferences.appearance.colorScheme)
        XCTAssertEqual(preferences.bubbleId, AppearancePreferences.defaultBubbleId)
        XCTAssertEqual(preferences.ownerBubble, DesignTokens.Colors.bubbleOwner)
        XCTAssertEqual(preferences.onOwnerBubble, DesignTokens.Colors.onBubbleOwner)
    }

    func testChatTextDefaultsToTheSystemFontAtTheSystemSize() {
        let preferences = AppearancePreferences(defaults: makeDefaults())
        XCTAssertEqual(preferences.chatFont, .system)
        XCTAssertEqual(preferences.chatSizeStep, ChatTextSize.standard)
        XCTAssertEqual(ChatTextSize.shifted(.large, by: preferences.chatSizeStep), .large)
    }

    func testChatTextChoicesPersistAndStepsStayInRange() {
        let defaults = makeDefaults()
        let first = AppearancePreferences(defaults: defaults)
        first.choose(chatFont: .family("Avenir Next"))
        first.choose(chatSizeStep: 9)
        let second = AppearancePreferences(defaults: defaults)
        XCTAssertEqual(second.chatFont, .family("Avenir Next"))
        XCTAssertEqual(second.chatSizeStep, ChatTextSize.steps.upperBound)
        second.choose(chatSizeStep: -9)
        XCTAssertEqual(AppearancePreferences(defaults: defaults).chatSizeStep, ChatTextSize.steps.lowerBound)
    }

    func testTheSizeStepMovesAlongTheSystemTextSizesAndStillFollowsTheSystem() {
        XCTAssertEqual(ChatTextSize.shifted(.large, by: -3), .xSmall)
        XCTAssertEqual(ChatTextSize.shifted(.large, by: 4), .accessibility1)
        XCTAssertEqual(ChatTextSize.shifted(.xxxLarge, by: 1), .accessibility1)
        XCTAssertEqual(ChatTextSize.shifted(.accessibility5, by: 4), .accessibility5)
        XCTAssertEqual(ChatTextSize.shifted(.xSmall, by: -3), .xSmall)
        XCTAssertLessThan(ChatTextSize.shifted(.large, by: 2), ChatTextSize.shifted(.accessibility3, by: 2))
    }

    func testChoicesPersistAcrossLaunches() {
        let defaults = makeDefaults()
        let first = AppearancePreferences(defaults: defaults)
        first.choose(appearance: .dark)
        let preset = DesignTokens.BubbleOwnerPresets.all[1]
        first.choose(bubbleId: preset.id)
        let second = AppearancePreferences(defaults: defaults)
        XCTAssertEqual(second.appearance, .dark)
        XCTAssertEqual(second.appearance.colorScheme, .dark)
        XCTAssertEqual(second.bubbleId, preset.id)
        XCTAssertEqual(second.ownerBubble, preset.bubble)
    }

    func testUnknownBubbleIsRejectedAndStoredUnknownFallsBack() {
        let defaults = makeDefaults()
        let preferences = AppearancePreferences(defaults: defaults)
        preferences.choose(bubbleId: "no-such-preset")
        XCTAssertEqual(preferences.bubbleId, AppearancePreferences.defaultBubbleId)
        defaults.set("removed-preset", forKey: AppearancePreferences.bubbleKey)
        XCTAssertEqual(AppearancePreferences(defaults: defaults).bubbleId, AppearancePreferences.defaultBubbleId)
    }

    func testPresetIdsAreUniqueAndNeverClashWithDefault() {
        let ids = DesignTokens.BubbleOwnerPresets.all.map(\.id)
        XCTAssertEqual(Set(ids).count, ids.count)
        XCTAssertFalse(ids.contains(AppearancePreferences.defaultBubbleId))
    }
}
