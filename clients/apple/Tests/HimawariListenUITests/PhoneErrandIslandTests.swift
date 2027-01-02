import CoreText
import Foundation
import HimawariCore
import HimawariDesign
import Testing
@testable import HimawariListenUI

struct PhoneErrandIslandTests {
    private static let phases: [PhoneErrandLiveState.Phase] = [.working, .watching, .yours, .done, .stopped]

    @Test func theSmallestIslandSaysHowFarItIsAndWhoseTurnItIs() {
        let words = Self.phases.map { PhoneErrandLiveState($0, "正在找", step: $0.isUnderWay ? 12 : nil).tiny }
        #expect(words.allSatisfy { $0?.isEmpty == false && $0?.hasPrefix("live.errand.") == false })
        #expect(words.first??.contains("12") == true)
        #expect(Set(words).count == 4)
    }

    @Test func beforeTheFirstStepItStillSaysSomething() {
        #expect(PhoneErrandLiveState(.working, "正在叫醒").tiny?.isEmpty == false)
    }

    @Test(arguments: ["zh-Hans", "en", "ja"]) func everyLanguageFitsTheSmallestIsland(language: String) throws {
        let folder = try #require(Bundle.module.url(forResource: language, withExtension: "lproj").flatMap(Bundle.init(url:)))
        func words(_ key: String) -> String { folder.localizedString(forKey: "live.errand.tiny.\(key)", value: nil, table: nil) }
        let all = ["starting", "yours", "done", "stopped"].map(words) + [String(format: words("step"), 100)]
        for said in all {
            #expect(!said.contains("live.errand"))
            #expect(widthAtSmallest(said) <= DesignTokens.Chat.liveActivityIslandTiny, "\(said) is cut off")
        }
    }

    @Test func sharedButNotWatchingSaysNothingToDo() {
        #expect(PhoneErrandLiveState(.resting, "").tiny == nil)
    }
}

private func widthAtSmallest(_ words: String) -> CGFloat {
    let font = CTFontCreateUIFontForLanguage(.emphasizedSystem, 12 * DesignTokens.Chat.liveActivityIslandTinyScale, nil)
    let line = CTLineCreateWithAttributedString(NSAttributedString(string: words, attributes: [NSAttributedString.Key(kCTFontAttributeName as String): font as Any]) as CFAttributedString)
    return CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil))
}
