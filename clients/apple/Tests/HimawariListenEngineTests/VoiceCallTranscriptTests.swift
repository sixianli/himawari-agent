#if os(macOS)
import AVFoundation
import Foundation
import HimawariCore
import Testing
@testable import HimawariListenEngine

@Suite(.serialized) struct VoiceCallTranscriptTests {
    private static let rate = 48_000.0
    private static let patience = Duration.seconds(20)

    private final class Told: @unchecked Sendable {
        private let lock = NSLock()
        private var pieces: [VoiceCaptured] = []
        func add(_ piece: VoiceCaptured) { lock.withLock { pieces.append(piece) } }
        var all: [VoiceCaptured] { lock.withLock { pieces } }
        func settled(_ throughMs: Int) -> Bool { all.contains(.settled(throughMs: throughMs)) }
    }

    private final class Flag: @unchecked Sendable {
        private let lock = NSLock()
        private var up = false
        func raise() { lock.withLock { up = true } }
        var raised: Bool { lock.withLock { up } }
    }

    private func comesTrue(_ met: @escaping @Sendable () -> Bool) async -> Bool {
        let clock = ContinuousClock()
        let until = clock.now + Self.patience
        while !met(), clock.now < until { try? await Task.sleep(for: .milliseconds(20)) }
        return met()
    }

    private func sound(_ seconds: Double) -> [Float] {
        (0 ..< Int(Self.rate * seconds)).map { Float(0.2 * sin(2 * .pi * 220 * Double($0) / Self.rate)) }
    }

    private func listening(_ told: Told) async -> VoiceCallTranscript {
        let transcript = VoiceCallTranscript { told.add($0) }
        transcript.start(locale: Locale(identifier: "zh-CN"))
        for _ in 0 ..< 50 { transcript.take(sound(0.02), rate: Self.rate) }
        transcript.settle(throughMs: 500)
        #expect(await comesTrue { told.settled(500) }, "dictation never came up")
        return transcript
    }

    private func finishes(_ transcript: VoiceCallTranscript) async -> Bool {
        let done = Flag()
        Task {
            await transcript.finish()
            done.raise()
        }
        return await comesTrue { done.raised }
    }

    @Test(.timeLimit(.minutes(5))) func hangingUpWithNothingLeftToSettleEnds() async {
        #expect(await finishes(await listening(Told())))
    }

    @Test(.timeLimit(.minutes(5))) func hangingUpWhileTheLastWordsAreBeingSettledEnds() async {
        let transcript = await listening(Told())
        transcript.settle(throughMs: 1_000)
        #expect(await finishes(transcript))
    }

    @Test(.timeLimit(.minutes(5))) func hangingUpAfterAskingForSoundThatNeverCameEnds() async {
        let transcript = await listening(Told())
        transcript.settle(throughMs: 1_200)
        #expect(await finishes(transcript))
    }

    @Test(.timeLimit(.minutes(5))) func hangingUpBeforeDictationIsReadyEnds() async {
        let transcript = VoiceCallTranscript { _ in }
        transcript.start(locale: Locale(identifier: "zh-CN"))
        transcript.take(sound(0.5), rate: Self.rate)
        transcript.settle(throughMs: 400)
        #expect(await finishes(transcript))
    }
}
#endif
