#if os(macOS)
import AVFoundation
import Foundation
import HimawariCore
import Testing
@testable import HimawariListenEngine

@Suite(.serialized) struct VoiceCallTranscriptTests {
    private static let rate = 48_000.0

    private struct NeverSettled: Error {}

    private func listening() async throws -> VoiceCallTranscript {
        let (told, tell) = AsyncStream.makeStream(of: VoiceCaptured.self)
        let transcript = VoiceCallTranscript()
        transcript.tell = { tell.yield($0) }
        transcript.start(locale: Locale(identifier: "zh-CN"))
        for _ in 0 ..< 50 { transcript.take(sound(0.02), rate: Self.rate) }
        transcript.settle(throughMs: 500)
        for await piece in told where piece == .settled(throughMs: 500) { return transcript }
        throw NeverSettled()
    }

    private func finishes(_ transcript: VoiceCallTranscript) async -> Bool {
        let (endings, end) = AsyncStream.makeStream(of: Void.self)
        Task {
            await transcript.finish()
            end.yield()
        }
        for await _ in endings { return true }
        return false
    }

    private func sound(_ seconds: Double) -> [Float] {
        (0 ..< Int(Self.rate * seconds)).map { Float(0.2 * sin(2 * .pi * 220 * Double($0) / Self.rate)) }
    }

    @Test(.timeLimit(.minutes(5))) func hangingUpWithNothingLeftToSettleEnds() async throws {
        let transcript = try await listening()
        #expect(await finishes(transcript))
    }

    @Test(.timeLimit(.minutes(5))) func hangingUpWhileTheLastWordsAreBeingSettledEnds() async throws {
        let transcript = try await listening()
        transcript.settle(throughMs: 1_000)
        #expect(await finishes(transcript))
    }

    @Test(.timeLimit(.minutes(5))) func hangingUpAfterAskingForSoundThatNeverCameEnds() async throws {
        let transcript = try await listening()
        transcript.settle(throughMs: 1_200)
        #expect(await finishes(transcript))
    }

    @Test(.timeLimit(.minutes(5))) func hangingUpBeforeDictationIsReadyEnds() async {
        let transcript = VoiceCallTranscript()
        transcript.start(locale: Locale(identifier: "zh-CN"))
        transcript.take(sound(0.5), rate: Self.rate)
        transcript.settle(throughMs: 400)
        #expect(await finishes(transcript))
    }
}
#endif
