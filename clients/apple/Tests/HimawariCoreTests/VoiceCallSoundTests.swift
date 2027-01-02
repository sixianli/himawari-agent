import Foundation
@testable import HimawariCore
import XCTest

final class VoiceCallSoundTests: XCTestCase {
    private func write(_ samples: [Float], to ring: SoundRing) -> Bool {
        samples.withUnsafeBufferPointer { ring.write($0) }
    }

    func testTheRingGivesBackEverySampleInOrderAcrossItsEnd() {
        let ring = SoundRing(capacity: 8)
        XCTAssertTrue(write([1, 2, 3, 4, 5], to: ring))
        XCTAssertEqual(ring.takeAll(), [1, 2, 3, 4, 5])
        XCTAssertTrue(write([6, 7, 8, 9, 10, 11], to: ring))
        XCTAssertEqual(ring.takeAll(), [6, 7, 8, 9, 10, 11])
        XCTAssertEqual(ring.takeAll(), [])
    }

    func testTheRingKnowsWhenTheFirstUnreadSampleWasHeard() {
        let ring = SoundRing(capacity: 8)
        for (samples, at) in [([1, 2, 3, 4] as [Float], 20.0), ([5, 6], 20.4)] {
            XCTAssertTrue(samples.withUnsafeBufferPointer { ring.write($0, at: at, rate: 10) })
        }
        XCTAssertEqual(ring.takeAll(rate: 10).at, 20, accuracy: 0.001)
        XCTAssertTrue([7, 8].withUnsafeBufferPointer { ring.write($0, at: 20.6, rate: 10) })
        let (samples, at) = ring.takeAll(rate: 10)
        XCTAssertEqual(samples, [7, 8])
        XCTAssertEqual(at, 20.6, accuracy: 0.001)
    }

    func testAFullRingRefusesNewSoundInsteadOfOverwritingWhatIsUnread() {
        let ring = SoundRing(capacity: 4)
        XCTAssertTrue(write([1, 2, 3], to: ring))
        XCTAssertFalse(write([4, 5], to: ring))
        XCTAssertEqual(ring.takeAll(), [1, 2, 3])
        XCTAssertTrue(write([4, 5, 6, 7], to: ring))
        XCTAssertEqual(ring.takeAll(), [4, 5, 6, 7])
    }

    func testOneThreadWritesWhileAnotherReadsWithoutLosingOrRepeatingSound() async {
        let ring = SoundRing(capacity: 512)
        let total = 48_000
        let reading = Task.detached {
            var heard: [Float] = []
            while heard.count < total {
                heard += ring.takeAll()
                await Task.yield()
            }
            return heard
        }
        await Task.detached {
            var next = 0
            while next < total {
                let chunk = (next ..< min(total, next + 97)).map(Float.init)
                if chunk.withUnsafeBufferPointer({ ring.write($0) }) { next += chunk.count } else { await Task.yield() }
            }
        }.value
        let heard = await reading.value
        XCTAssertEqual(heard, (0 ..< total).map(Float.init))
    }

    func testServerSoundIsReadAsLittleEndianSamplesAndALeftoverByteIsIgnored() {
        XCTAssertEqual(VoicePCM.samples(Data([0x00, 0x40, 0x00, 0xC0, 0x7F])), [0.5, -0.5])
        XCTAssertEqual(VoicePCM.samples(Data([0xFF, 0x00, 0x40]).dropFirst()), [0.5])
        XCTAssertEqual(VoicePCM.decibels([0.1, -0.1]), -20, accuracy: 0.001)
        XCTAssertEqual(VoiceLevel.share(decibels: VoicePCM.decibels([0, 0])), 0)
    }

    func testOnlySoundThatFinishedPlayingCountsAsPlayed() {
        var playback = VoicePlayback(framesPerSecond: 48_000)
        playback.begin(reply: 1)
        let first = playback.queue(frames: 3_840)
        let second = playback.queue(frames: 3_840)
        XCTAssertEqual(first.silence, 48 * VoicePlayback.firstSilenceMs)
        XCTAssertEqual(second.silence, 0)
        playback.finished(first)
        XCTAssertTrue(playback.isPlaying(reply: 1))
        XCTAssertEqual(playback.stop(), 80)
        XCTAssertFalse(playback.isPlaying)
        playback.finished(second)
        XCTAssertEqual(playback.stop(), 80)
    }

    func testAReplyStaysPlayingUntilItsTailIsHeardEvenAfterTheNextOneBegins() {
        var playback = VoicePlayback(framesPerSecond: 48_000)
        playback.begin(reply: 1)
        let tail = playback.queue(frames: 4_800)
        playback.begin(reply: 2)
        let next = playback.queue(frames: 4_800)
        XCTAssertTrue(playback.isPlaying(reply: 1))
        playback.finished(tail)
        XCTAssertFalse(playback.isPlaying(reply: 1))
        XCTAssertTrue(playback.isPlaying(reply: 2))
        playback.finished(next)
        XCTAssertEqual(playback.stop(), 100)
    }

    func testAGapInTheMiddleOfAReplyWaitsLongerBeforeGoingOn() {
        var playback = VoicePlayback(framesPerSecond: 48_000)
        playback.begin(reply: 1)
        playback.finished(playback.queue(frames: 480))
        XCTAssertEqual(playback.queue(frames: 480).silence, 48 * VoicePlayback.silenceAfterGapMs)
    }

    func testWordsSettleWhereTheServerAsksAndLaterRewritesOfThemAreDropped() {
        var words = VoiceCallWords()
        XCTAssertEqual(words.heard("明天", isFinal: false, from: 0, to: 0.6), VoiceHeard(fromMs: 0, toMs: 600, text: "明天", isFinal: false))
        XCTAssertEqual(words.heard("明天下午三点", isFinal: false, from: 0, to: 1.4)?.text, "明天下午三点")
        XCTAssertFalse(words.unsettled(throughMs: 500))
        XCTAssertNil(words.settle(throughMs: 500))
        XCTAssertTrue(words.unsettled(throughMs: 1_600))
        XCTAssertEqual(words.settle(throughMs: 1_600), VoiceHeard(fromMs: 0, toMs: 1_400, text: "明天下午三点", isFinal: true))
        XCTAssertNil(words.heard("明天下午三点", isFinal: true, from: 0, to: 1.4))
        XCTAssertEqual(words.heard("提醒我", isFinal: true, from: 1.4, to: 2.2)?.fromMs, 1_400)
    }

    func testAFinalPieceLeavesNothingToSettleAndEmptyResultsAreNotSent() {
        var words = VoiceCallWords()
        XCTAssertNil(words.heard("", isFinal: true, from: 0, to: 0.2))
        _ = words.heard("好", isFinal: false, from: 0.2, to: 0.5)
        XCTAssertEqual(words.heard("好的", isFinal: true, from: 0.2, to: 0.7)?.isFinal, true)
        XCTAssertNil(words.settle(throughMs: 5_000))
    }

    func testWordsHeardAfterSkippedSoundKeepTheCallsClock() {
        var words = VoiceCallWords()
        words.startsAtMs = 10_000
        XCTAssertEqual(words.heard("喂", isFinal: true, from: 0.5, to: 1)?.fromMs, 10_500)
    }

    func testSoundThatWaitedIsHandedOverInShortPiecesWithNothingLost() {
        let waited = (0 ..< 48_500).map(Float.init)
        let pieces = VoicePCM.pieces(waited, rate: 48_000)
        XCTAssertTrue(pieces.allSatisfy { $0.count <= 960 })
        XCTAssertEqual(pieces.flatMap { $0 }, waited)
        XCTAssertTrue(VoicePCM.pieces([], rate: 48_000).isEmpty)
    }
}
