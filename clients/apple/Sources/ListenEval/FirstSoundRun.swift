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

    private struct Heard {
        var arrived: Duration?
        var quiet = 0
        var speaks = false
    }

    func run() async throws {
        let voice = PhoneVoice(language: "zh-Hans")
        try await Task.sleep(for: Self.beforeTheFirstReply)
        var silent: [String] = []
        for sentence in Self.sentences {
            let heard = await listen(to: sentence, from: voice, cutsIn: false)
            report("FIRST_SOUND", sentence, heard)
            if !heard.speaks { silent.append(sentence) }
        }
        for (sentence, next) in zip(Self.sentences, Self.sentences.dropFirst()) {
            _ = await listen(to: sentence, from: voice, cutsIn: true)
            let heard = await listen(to: next, from: voice, cutsIn: false)
            report("AFTER_CUTTING_IN", next, heard)
            if !heard.speaks { silent.append(next) }
        }
        if let first = silent.first { throw EvalFailure.synthesisFailed("\(first) (\(silent.count) silent)") }
    }

    private func listen(to sentence: String, from voice: PhoneVoice, cutsIn: Bool) async -> Heard {
        let asked = ContinuousClock.now
        var heard = Heard()
        for await sound in voice.sound(saying: sentence) {
            if heard.arrived == nil { heard.arrived = asked.duration(to: .now) }
            if cutsIn { break }
            guard !heard.speaks else { continue }
            let samples = sound.withUnsafeBytes { Array($0.bindMemory(to: Int16.self)) }
            if let first = samples.firstIndex(where: { abs(Int($0)) > Int(Self.audible) }) {
                heard.quiet += first
                heard.speaks = true
            } else {
                heard.quiet += samples.count
            }
        }
        return heard
    }

    private func report(_ name: String, _ sentence: String, _ heard: Heard) {
        let made = heard.arrived.map { "\(Int($0 / .milliseconds(1)))ms" } ?? "never"
        print("\(name) \(sentence) made=\(made) speaks=\(heard.speaks) quietAtTheStart=\(heard.quiet * 1000 / VoicePCM.speakerRate)ms")
    }
}
#endif
