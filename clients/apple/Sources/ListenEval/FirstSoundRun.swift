#if os(macOS)
import Foundation
import HimawariCore
import HimawariListenEngine

struct FirstSoundRun {
    private static let sentences = [
        "可以，明天上午十点。", "从东京站过去大约四十分钟。", "我去查一下今晚的天气。", "已经设好了，明早七点提醒你。",
        "这家店周一休息，周二再去比较好。", "Python 3.13 已经装好了。", "没有新邮件。", "你上次说想换一家近一点的。",
    ]
    private static let audible: Int16 = 200
    private static let beforeTheFirstReply = Duration.seconds(3)

    func run() async throws {
        let voice = PhoneVoice(language: "zh-Hans")
        try await Task.sleep(for: Self.beforeTheFirstReply)
        for (index, sentence) in Self.sentences.enumerated() {
            let asked = ContinuousClock.now
            var arrived: Duration?
            var quiet = 0
            var speaks = false
            for await sound in voice.sound(saying: sentence) {
                if arrived == nil { arrived = asked.duration(to: .now) }
                guard !speaks else { continue }
                let samples = sound.withUnsafeBytes { Array($0.bindMemory(to: Int16.self)) }
                if let first = samples.firstIndex(where: { abs(Int($0)) > Int(Self.audible) }) {
                    quiet += first
                    speaks = true
                } else {
                    quiet += samples.count
                }
            }
            guard let arrived, speaks else { throw EvalFailure.synthesisFailed(sentence) }
            print("FIRST_SOUND \(index) made=\(Int(arrived / .milliseconds(1)))ms quietAtTheStart=\(quiet * 1000 / VoicePCM.speakerRate)ms")
        }
    }
}
#endif
