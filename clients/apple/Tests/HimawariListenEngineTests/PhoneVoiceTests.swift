#if os(iOS) || os(macOS)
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

    @Test(.timeLimit(.minutes(2))) func aSentenceIsSpokenToItsLastWordAlsoRightAfterTheOneBeforeWasCutShort() async {
        let sentences = ["从东京站过去大约四十分钟。", "这家店周一休息，周二再去比较好。", "先坐中央线到新宿，再换小田急线。到站以后往南走五分钟，右手边就是。"]
        var whole: [String: Int] = [:]
        for sentence in sentences { whole[sentence] = await length(of: sentence, from: PhoneVoice(language: "zh-Hans-CN")) }
        #expect(whole[sentences[2]] ?? 0 > whole[sentences[0]] ?? 0)

        let voice = PhoneVoice(language: "zh-Hans-CN")
        for sentence in sentences {
            for await _ in voice.sound(saying: "这一句很长很长，会被打断，后面的话都不用再说出来了，因为主人已经开口说别的事情了。") { break }
            let spoken = await length(of: sentence, from: voice)
            let expected = whole[sentence] ?? 0
            #expect(abs(spoken - expected) <= expected / 10, "\(sentence) lasted \(spoken) ms instead of \(expected)")
        }
    }

    private func length(of sentence: String, from voice: PhoneVoice) async -> Int {
        var sound = Data()
        for await piece in voice.sound(saying: sentence) { sound += piece }
        return VoicePCM.milliseconds(sound)
    }
}
#endif
