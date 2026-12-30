import AVFoundation
import Foundation

struct Reading {
    var frames = 0
    var rate = 0.0
    var first = -1.0
    var cancelled = false
    var long: Int { rate == 0 ? 0 : Int(Double(frames) * 1000 / rate) }
}

final class Reader: NSObject, AVSpeechSynthesizerDelegate, @unchecked Sendable {
    private let synthesizer = AVSpeechSynthesizer()
    private let lock = NSLock()
    private var reading = Reading()
    private var done = DispatchSemaphore(value: 0)

    override init() {
        super.init()
        synthesizer.delegate = self
    }

    func read(_ sentence: String, voice: AVSpeechSynthesisVoice?, cut: Bool = false) async -> Reading {
        await withCheckedContinuation { going in
            DispatchQueue.global().async {
                let done = DispatchSemaphore(value: 0)
                let heard = DispatchSemaphore(value: 0)
                self.lock.withLock {
                    self.reading = Reading()
                    self.done = done
                }
                let utterance = AVSpeechUtterance(string: sentence)
                utterance.voice = voice
                utterance.prefersAssistiveTechnologySettings = false
                let asked = Date()
                self.synthesizer.write(utterance) { made in
                    guard let made = made as? AVAudioPCMBuffer, made.frameLength > 0 else { return }
                    self.lock.withLock {
                        if self.reading.first < 0 { self.reading.first = Date().timeIntervalSince(asked) }
                        self.reading.frames += Int(made.frameLength)
                        self.reading.rate = made.format.sampleRate
                    }
                    heard.signal()
                }
                if cut {
                    _ = heard.wait(timeout: .now() + 20)
                    self.synthesizer.stopSpeaking(at: .immediate)
                }
                if done.wait(timeout: .now() + 5) == .timedOut { print("NEVER_ENDED \(sentence)") }
                going.resume(returning: self.lock.withLock { self.reading })
            }
        }
    }

    func speechSynthesizer(_: AVSpeechSynthesizer, didFinish _: AVSpeechUtterance) { lock.withLock { _ = done.signal() } }

    func speechSynthesizer(_: AVSpeechSynthesizer, didCancel _: AVSpeechUtterance) {
        lock.withLock {
            reading.cancelled = true
            _ = done.signal()
        }
    }
}

let sentences = ["可以，明天上午十点。", "从东京站过去大约四十分钟。", "Python 3.13 已经装好了。", "这家店周一休息，周二再去比较好。"]
setvbuf(stdout, nil, _IOLBF, 0)
let began = Date()

func note(_ words: String) { print("\(Int(Date().timeIntervalSince(began) * 1000))ms \(words)") }

func say(_ name: String, _ sentence: String, _ reading: Reading) {
    note("\(name) \(reading.long > 120 * sentence.count ? "whole" : "BROKEN") long=\(reading.long)ms first=\(Int(reading.first * 1000))ms \(sentence)")
}

func chinese() -> [String] { AVSpeechSynthesisVoice.speechVoices().filter { $0.language.hasPrefix("zh") && !$0.identifier.contains("eloquence") }.map(\.identifier).sorted() }

let watching = NotificationCenter.default.addObserver(forName: AVSpeechSynthesizer.availableVoicesDidChangeNotification, object: nil, queue: nil) { _ in
    note("VOICES_CHANGED")
    DispatchQueue.global().async { note("NOW \(chinese())") }
}
note("LANGUAGE \(Locale.preferredLanguages) default=\(AVSpeechSynthesisVoice(language: nil)?.identifier ?? "none") current=\(AVSpeechSynthesisVoice.currentLanguageCode())")
note("VOICES \(chinese())")
let held = AVSpeechSynthesisVoice(language: "zh-Hans")
let kept = held?.identifier ?? ""
note("KEPT \(kept)")
let same = Reader()
var gone = 0
for round in 0 ..< 16 where gone < 3 {
    let sentence = sentences[round % sentences.count]
    let looked = Date()
    let found = AVSpeechSynthesisVoice(identifier: kept)
    let lookedFor = Int(Date().timeIntervalSince(looked) * 1000)
    if found == nil { gone += 1 }
    note("LOOKUP \(found?.identifier ?? "NIL") in \(lookedFor)ms")
    say("  BY_KEPT_ID_SAME_READER", sentence, await same.read(sentence, voice: found))
    say("  BY_KEPT_ID_NEW_READER", sentence, await Reader().read(sentence, voice: AVSpeechSynthesisVoice(identifier: kept)))
    say("  BY_HELD_VOICE", sentence, await Reader().read(sentence, voice: held))
    let now = Date()
    let chosen = AVSpeechSynthesisVoice(language: "zh-Hans")
    let chose = Int(Date().timeIntervalSince(now) * 1000)
    let listing = Date()
    let count = AVSpeechSynthesisVoice.speechVoices().count
    note("  CHOSEN_NOW \(chosen?.identifier ?? "NIL") in \(chose)ms, listing \(count) took \(Int(Date().timeIntervalSince(listing) * 1000))ms")
    say("  CHOSEN_AGAIN_SAME_READER", sentence, await same.read(sentence, voice: chosen))
    if gone == 0 { try await Task.sleep(for: .seconds(1)) }
}
let settled = AVSpeechSynthesisVoice(language: "zh-Hans")
note("NO_VOICE_AT_ALL")
for sentence in sentences { say("  NIL_VOICE", sentence, await Reader().read(sentence, voice: nil)) }
note("AFTER_A_CUT_WITH_THE_SAME_READER \(settled?.identifier ?? "NIL")")
for sentence in sentences + sentences {
    let cut = await same.read("这一句很长很长，会被打断，后面的话都不用再说出来了，因为主人已经开口说别的事情了。", voice: settled, cut: true)
    note("  CUT after \(cut.long)ms cancelled=\(cut.cancelled)")
    say("  AFTER_CUT", sentence, await same.read(sentence, voice: settled))
}
note("SPEED_NEW_READER")
for sentence in sentences + sentences { say("  NEW", sentence, await Reader().read(sentence, voice: settled)) }
note("SPEED_SAME_READER")
for sentence in sentences + sentences { say("  SAME", sentence, await same.read(sentence, voice: settled)) }
NotificationCenter.default.removeObserver(watching)
