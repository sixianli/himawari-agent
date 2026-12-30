import AVFoundation
import Foundation

struct Reading {
    var buffers: [Int] = []
    var rates: Set<Double> = []
    var loudest: Float = 0
    var words = 0
    var lastWordEnds = 0
    var started = false
    var cancelled = false
    var seconds = 0.0
}

final class Reader: NSObject, AVSpeechSynthesizerDelegate, @unchecked Sendable {
    let synthesizer = AVSpeechSynthesizer()
    private let lock = NSLock()
    private var reading = Reading()
    private var done: DispatchSemaphore?

    override init() {
        super.init()
        synthesizer.delegate = self
    }

    func read(_ sentence: String, voice: AVSpeechSynthesisVoice?, cutAfterFirst: Bool = false) async -> Reading {
        await withCheckedContinuation { going in
            DispatchQueue.global().async {
                let done = DispatchSemaphore(value: 0)
                self.lock.withLock {
                    self.reading = Reading()
                    self.done = done
                }
                let utterance = AVSpeechUtterance(string: sentence)
                utterance.voice = voice
                utterance.prefersAssistiveTechnologySettings = false
                let asked = Date()
                self.synthesizer.write(utterance) { made in
                    guard let made = made as? AVAudioPCMBuffer else { return }
                    self.lock.withLock {
                        self.reading.buffers.append(Int(made.frameLength))
                        self.reading.rates.insert(made.format.sampleRate)
                        if let floats = made.floatChannelData?[0] {
                            for index in 0 ..< Int(made.frameLength) { self.reading.loudest = max(self.reading.loudest, abs(floats[index])) }
                        } else if let whole = made.int16ChannelData?[0] {
                            for index in 0 ..< Int(made.frameLength) { self.reading.loudest = max(self.reading.loudest, abs(Float(whole[index]) / 32_768)) }
                        }
                    }
                    if cutAfterFirst, made.frameLength > 0 { done.signal() }
                }
                let ended = done.wait(timeout: .now() + 20)
                if cutAfterFirst { self.synthesizer.stopSpeaking(at: .immediate) }
                var result = self.lock.withLock { self.reading }
                result.seconds = Date().timeIntervalSince(asked)
                if ended == .timedOut { result.cancelled = true }
                going.resume(returning: result)
            }
        }
    }

    func speechSynthesizer(_: AVSpeechSynthesizer, didStart _: AVSpeechUtterance) { lock.withLock { reading.started = true } }

    func speechSynthesizer(_: AVSpeechSynthesizer, willSpeakRangeOfSpeechString range: NSRange, utterance _: AVSpeechUtterance) {
        lock.withLock {
            reading.words += 1
            reading.lastWordEnds = max(reading.lastWordEnds, range.location + range.length)
        }
    }

    func speechSynthesizer(_: AVSpeechSynthesizer, didFinish _: AVSpeechUtterance) { lock.withLock { _ = done?.signal() } }

    func speechSynthesizer(_: AVSpeechSynthesizer, didCancel _: AVSpeechUtterance) {
        lock.withLock {
            reading.cancelled = true
            _ = done?.signal()
        }
    }
}

let sentences = [
    "可以，明天上午十点。", "从东京站过去大约四十分钟。", "我去查一下今晚的天气。", "已经设好了，明早七点提醒你。",
    "这家店周一休息，周二再去比较好。", "Python 3.13 已经装好了。", "没有新邮件。", "你上次说想换一家近一点的。",
]

func show(_ name: String, _ sentence: String, _ reading: Reading) -> Bool {
    let frames = reading.buffers.reduce(0, +)
    let rate = reading.rates.first ?? 0
    let long = rate == 0 ? 0 : Int(Double(frames) * 1000 / rate)
    let whole = long > 120 * sentence.count
    print("\(name) \(whole ? "whole" : "BROKEN") long=\(long)ms buffers=\(reading.buffers.count) first=\(reading.buffers.prefix(4)) rate=\(reading.rates) loudest=\(reading.loudest) started=\(reading.started) words=\(reading.words) upTo=\(reading.lastWordEnds)/\((sentence as NSString).length) cancelled=\(reading.cancelled) took=\(Int(reading.seconds * 1000))ms \(sentence)")
    return whole
}

func burn(_ threads: Int) {
    for _ in 0 ..< threads {
        Thread.detachNewThread {
            var value = 1.0
            while true { value = sin(value) + 1 }
        }
    }
}

let mode = CommandLine.arguments.dropFirst().first ?? "new"
let load = Int(CommandLine.arguments.dropFirst(2).first ?? "0") ?? 0
let chinese = AVSpeechSynthesisVoice.speechVoices().filter { $0.language.hasPrefix("zh") }
let usual = AVSpeechSynthesisVoice(language: "zh-Hans")
print("MODE \(mode) load=\(load) usual=\(usual?.identifier ?? "none") all=\(chinese.map { "\($0.identifier)|\($0.language)|\($0.quality.rawValue)" })")
if load > 0 { burn(load) }

var brokenOnes = 0
let warm = Reader()
if mode.contains("warm") { _ = show("WARM", "好好好好", await warm.read("好好好好", voice: usual)) }
if mode.contains("wait") { try await Task.sleep(for: .seconds(3)) }
let one = mode.contains("warm") && mode.contains("same") ? warm : Reader()
var kept: [Reader] = []
for round in 0 ..< 3 {
    for sentence in sentences {
        let reader = mode.contains("same") ? one : Reader()
        if mode.contains("keep") { kept.append(reader) }
        if mode.contains("cut") {
            let long = Reader()
            _ = await long.read("这一句很长很长，会被打断，后面的话都不用再说出来了，因为主人已经开口说别的事情了。", voice: usual, cutAfterFirst: true)
        }
        if !show("R\(round)", sentence, await reader.read(sentence, voice: usual)) { brokenOnes += 1 }
        if brokenOnes == 1 {
            print("BROKE_AT \(Date())")
            _ = show("  RETRY_SAME", sentence, await reader.read(sentence, voice: usual))
            let fresh = Reader()
            _ = show("  RETRY_NEW", sentence, await fresh.read(sentence, voice: usual))
            _ = show("  RETRY_NEW_VOICE_OBJECT", sentence, await Reader().read(sentence, voice: AVSpeechSynthesisVoice(identifier: usual?.identifier ?? "")))
            for other in chinese where other.identifier != usual?.identifier {
                _ = show("  OTHER \(other.identifier)", sentence, await Reader().read(sentence, voice: other))
            }
            _ = show("  ENGLISH", "This is a sentence in English.", await Reader().read("This is a sentence in English.", voice: AVSpeechSynthesisVoice(language: "en-US")))
            try await Task.sleep(for: .seconds(2))
            _ = show("  AFTER_2S_NEW", sentence, await Reader().read(sentence, voice: usual))
            brokenOnes += 1
        }
    }
}
print("RESULT \(mode) load=\(load) broken=\(max(0, brokenOnes - 1)) of \(sentences.count * 3)")
