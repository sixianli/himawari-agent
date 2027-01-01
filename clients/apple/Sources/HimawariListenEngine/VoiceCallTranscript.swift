#if os(iOS) || os(macOS)
@preconcurrency import AVFoundation
import Foundation
import HimawariCore
import Synchronization

package final class VoiceCallTranscript: @unchecked Sendable {
    private struct Sound {
        let rate: Double
        var samples: [Float]
    }

    private static let mostWaitingSeconds = 60.0
    private static let settleWait = Duration.seconds(1)
    private static let lastWordsWait = Duration.seconds(5)
    private static let resultsWait = 12
    private static let resultsPause = Duration.milliseconds(10)

    private let teller = Mutex<@Sendable (VoiceCaptured) -> Void>({ _ in })
    private let condition: @Sendable (String) -> Void
    private let wordsFrom: TimeInterval
    private let lock = NSLock()
    private var words = VoiceCallWords()
    private var pipeline: SpeechPipeline?
    private var waiting: [Sound] = []
    private var listens = true
    private var making: Task<Void, Never>?
    private var settling: Task<Void, Never>?

    package var tell: @Sendable (VoiceCaptured) -> Void {
        get { teller.withLock { $0 } }
        set { teller.withLock { $0 = newValue } }
    }

    package init(wordsFrom: TimeInterval = 0, condition: @escaping @Sendable (String) -> Void = { _ in }) {
        self.wordsFrom = wordsFrom
        self.condition = condition
    }

    package func start(locale: Locale) {
        let making = Task { [weak self] in
            do {
                let pipeline = try await SpeechPipeline.make(preferred: locale, sensitivity: .medium, engine: .dictation, keepsEverySound: true)
                try await pipeline.start(onStopped: { [weak self] error in self?.condition("stopped-\(Self.name(error))") }) { [weak self] piece in self?.heard(piece) }
                guard let self, self.ready(pipeline) else {
                    await pipeline.cancel()
                    return
                }
                self.condition("ready")
            } catch {
                self?.condition("failed-\(Self.name(error))")
                self?.giveUp()
            }
        }
        lock.withLock { self.making = making }
    }

    package func take(_ samples: [Float], rate: Double) {
        lock.withLock {
            if let pipeline {
                if let buffer = Self.buffer(samples, rate: rate) { pipeline.feed(buffer) }
                return
            }
            guard listens else { return }
            if waiting.last?.rate == rate {
                waiting[waiting.count - 1].samples += samples
            } else {
                waiting.append(Sound(rate: rate, samples: samples))
            }
            dropTheOldest()
        }
    }

    package func settle(throughMs: Int) {
        lock.withLock {
            settling = Task { [previous = settling, making] in
                await previous?.value
                await making?.value
                await settled(throughMs)
                tell(.settled(throughMs: throughMs))
            }
        }
    }

    package func finish() async {
        let last = lock.withLock {
            listens = false
            waiting = []
            pipeline?.endInput()
            let finishing = Task { [pipeline] in
                await pipeline?.finish(within: Self.lastWordsWait)
                promote(throughMs: .max)
            }
            settling = finishing
            self.making = nil
            pipeline = nil
            return finishing
        }
        await last.value
    }

    private func settled(_ throughMs: Int) async {
        let (pipeline, startsAtMs) = lock.withLock { (self.pipeline, words.startsAtMs) }
        if let pipeline {
            await pipeline.finalize(through: Double(max(0, throughMs - startsAtMs)) / 1000, within: Self.settleWait)
            for _ in 0 ..< Self.resultsWait where lock.withLock({ words.unsettled(throughMs: throughMs) }) {
                try? await Task.sleep(for: Self.resultsPause)
            }
        }
        promote(throughMs: throughMs)
    }

    private func promote(throughMs: Int) {
        if let piece = lock.withLock({ words.settle(throughMs: throughMs) }) { tell(.heard(piece)) }
    }

    private func heard(_ piece: TranscriptPiece) {
        let heard = lock.withLock {
            let from = wordsFrom - Double(words.startsAtMs) / 1000
            return words.heard(from > 0 ? piece.words.said(after: from) : piece.text, isFinal: piece.isFinal, from: max(piece.start, min(from, piece.end)), to: piece.end)
        }
        if let heard { tell(.heard(heard)) }
    }

    private func ready(_ made: SpeechPipeline) -> Bool {
        lock.withLock {
            guard listens else { return false }
            for sound in waiting {
                for piece in VoicePCM.pieces(sound.samples, rate: sound.rate) {
                    if let buffer = Self.buffer(piece, rate: sound.rate) { made.feed(buffer) }
                }
            }
            waiting = []
            pipeline = made
            return true
        }
    }

    private static func name(_ error: Error) -> String {
        if let known = error as? SpeechPipelineError { return String(describing: known) }
        let known = error as NSError
        return "\(known.domain)-\(known.code)"
    }

    private func giveUp() {
        lock.withLock {
            listens = false
            waiting = []
        }
    }

    private func dropTheOldest() {
        while let first = waiting.first {
            let seconds = waiting.reduce(0) { $0 + Double($1.samples.count) / $1.rate }
            guard seconds > Self.mostWaitingSeconds else { return }
            let extra = min(first.samples.count, Int((seconds - Self.mostWaitingSeconds + 1) * first.rate))
            words.startsAtMs += Int((Double(extra) / first.rate * 1000).rounded())
            if extra == first.samples.count { waiting.removeFirst() } else { waiting[0].samples.removeFirst(extra) }
        }
    }

    private static func buffer(_ samples: [Float], rate: Double) -> AVAudioPCMBuffer? {
        guard let format = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1) else { return nil }
        return AVAudioPCMBuffer.holding(samples, format: format)
    }
}
#endif
