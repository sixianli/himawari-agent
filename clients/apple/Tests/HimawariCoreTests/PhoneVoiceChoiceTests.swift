@testable import HimawariCore
import Testing

@Suite struct PhoneVoiceChoiceTests {
    private let installed = [
        InstalledVoice(id: "compact.zh-CN.Tingting", language: "zh-CN", quality: 1),
        InstalledVoice(id: "premium.zh-CN.Yue", language: "zh-CN", quality: 3),
        InstalledVoice(id: "premium.zh-CN.Sichuan", language: "zh-CN-u-sd-cnsc", quality: 3),
        InstalledVoice(id: "compact.zh-TW.Meijia", language: "zh-TW", quality: 1),
        InstalledVoice(id: "premium.zh-HK.Sinji", language: "zh-HK", quality: 3),
        InstalledVoice(id: "compact.en-US.Samantha", language: "en-US", quality: 1),
        InstalledVoice(id: "premium.en-GB.Serena", language: "en-GB", quality: 3),
    ]

    private func best(_ preferred: String, usual: String? = nil, among voices: [InstalledVoice]? = nil) -> String? {
        PhoneVoiceChoice.best(for: preferred, usual: usual, among: voices ?? installed)?.id
    }

    @Test func itTakesTheBestInstalledVoiceOfTheLanguageThePhoneIsIn() {
        #expect(best("zh-Hans-CN", usual: "compact.zh-CN.Tingting") == "premium.zh-CN.Yue")
        #expect(best("zh-Hans-JP") == "premium.zh-CN.Yue")
    }

    @Test func aBetterVoiceOfAnotherPlaceOrDialectIsNotTaken() {
        #expect(best("zh-Hant-TW") == "compact.zh-TW.Meijia")
        #expect(best("zh-HK") == "premium.zh-HK.Sinji")
        #expect(best("en-JP") == "compact.en-US.Samantha")
        #expect(best("en-GB") == "premium.en-GB.Serena")
    }

    @Test func amongEquallyGoodVoicesTheOneChosenInSettingsWins() {
        let pair = [InstalledVoice(id: "a", language: "zh-CN", quality: 2), InstalledVoice(id: "b", language: "zh-CN", quality: 2)]
        #expect(best("zh-Hans-CN", usual: "b", among: pair) == "b")
        #expect(best("zh-Hans-CN", among: pair) == "a")
    }

    @Test func aLanguageNoInstalledVoiceSpeaksIsLeftToThePhone() {
        #expect(best("ko-KR") == nil)
    }
}
