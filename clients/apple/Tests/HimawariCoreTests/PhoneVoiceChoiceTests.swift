@testable import HimawariCore
import Testing

@Suite struct PhoneVoiceChoiceTests {
    @Test func itSpeaksTheLanguageOfTheSentenceInTheOwnersVarietyOfIt() {
        #expect(PhoneVoiceChoice.tag(spoken: "zh-Hans", preferred: ["ja-JP", "zh-Hans-CN"]) == "zh-Hans-CN")
        #expect(PhoneVoiceChoice.tag(spoken: "en", preferred: ["zh-Hans-CN", "en-GB"]) == "en-GB")
        #expect(PhoneVoiceChoice.tag(spoken: "ja", preferred: ["zh-Hans-CN"]) == "ja")
        #expect(PhoneVoiceChoice.tag(spoken: nil, preferred: ["zh-Hans-CN"]) == "zh-Hans-CN")
    }
}
