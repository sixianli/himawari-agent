#if os(macOS)
import Foundation
import HimawariCore
import Testing
@testable import HimawariListenEngine

@Suite(.serialized) struct PhoneVoiceTests {
    @Test(.timeLimit(.minutes(2))) func aSentenceBecomesSoundAPersonCanHear() async {
        let voice = PhoneVoice(language: "zh-Hans-CN")
        for sentence in ["好，我查一下。", "这个文件叫 Sunflower Report。", "Sure, one moment.", "日语里说こんにちは。"] {
            var sound = Data()
            for await piece in voice.sound(saying: sentence) { sound += piece }
            #expect(VoicePCM.milliseconds(sound) > 400, "\(sentence) was \(VoicePCM.milliseconds(sound)) ms long")
            #expect(VoicePCM.decibels(VoicePCM.samples(sound)) > -50)
        }
    }

    @Test(.timeLimit(.minutes(2))) func aSentenceCutShortDoesNotHoldUpTheNextOne() async {
        let voice = PhoneVoice(language: "zh-Hans-CN")
        let cut = Task {
            for await _ in voice.sound(saying: "这一句很长很长，会被打断，后面的话都不用再说出来了，因为主人已经开口说别的事情了。") {}
        }
        try? await Task.sleep(for: .milliseconds(30))
        cut.cancel()
        await cut.value
        var next = Data()
        for await piece in voice.sound(saying: "好，你说。") { next += piece }
        #expect(VoicePCM.milliseconds(next) > 200)
    }
}
#endif
