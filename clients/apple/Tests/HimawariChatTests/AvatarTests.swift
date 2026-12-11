import CoreGraphics
import Foundation
@testable import HimawariCore
import Testing
@testable import HimawariChat
@testable import HimawariDesign

struct AvatarTests {
    private func run(_ mood: AvatarMood, seconds: Double, seed: UInt64 = 7) -> [AvatarPose] {
        let motion = AvatarMotion(mood: .idle, seed: seed)
        motion.set(mood)
        return (0 ..< Int(seconds * 60)).map { _ in motion.step(1.0 / 60) }
    }

    private func turns(_ values: [Double]) -> Int {
        zip(zip(values, values.dropFirst()), values.dropFirst(2)).filter { pair, next in
            (pair.1 - pair.0) * (next - pair.1) < 0
        }.count
    }

    @Test func theMouthKeepsMovingWhileWritingAnAnswer() {
        let poses = run(.answering, seconds: 3)
        let opens = poses.map(\.face.open)
        #expect(turns(opens) >= 12, "the mouth opened and closed only \(turns(opens)) times in 3 seconds of answering")
        #expect((opens.max() ?? 0) > 0.6)
        #expect(poses.contains { $0.face.tongue > 0.2 })
    }

    @Test func aClosedMouthStaysClosedWhenNothingIsSaid() {
        let poses = run(.failed, seconds: 3)
        #expect(poses.suffix(60).allSatisfy { $0.face.open < 0.06 })
        #expect(poses.last.map { $0.face.smile < -0.5 } == true)
    }

    @Test func theFaceIsRepaintedOnlyWhenItVisiblyChanges() {
        let scene = AvatarScene(pixels: 108)
        let motion = AvatarMotion(mood: .idle, seed: 7)
        let frames = 20 * AvatarMotion.framesPerSecond
        for _ in 0 ..< frames {
            scene.apply(motion.step(1.0 / Double(AvatarMotion.framesPerSecond)))
        }
        #expect(scene.facePaints <= scene.faceChanges)
        #expect(scene.facePaints < frames / 3, "idle repainted the face \(scene.facePaints) times in \(frames) frames")
    }

    @Test func idleIsNeverFrozen() {
        let poses = run(.idle, seconds: 20)
        #expect(poses.contains { $0.face.open > 0.1 || abs($0.face.side) > 0.3 || $0.face.browA > 0.3 }, "no small action in 20 seconds of idle")
        #expect(poses.contains { $0.eyeOpenness < 0.3 }, "no blink in 20 seconds")
        #expect(poses.allSatisfy { $0.stars.allSatisfy { $0 == 0 } })
    }

    @Test func sleepingClosesTheEyesAndShowsTheZs() throws {
        let last = try #require(run(.offline, seconds: 3).last)
        #expect(last.eyeOpenness <= 0.05)
        #expect(last.mood.showsSymbol)
        #expect(AvatarPainter.symbol(for: .offline, time: last.time, moodTime: last.moodTime, side: 64) != nil)
    }

    @Test func finishingThrowsStarsAndIdleShowsNoSymbol() throws {
        let finished = try #require(run(.finished, seconds: 1.5).last)
        #expect(finished.stars.contains { $0 > 0.1 })
        #expect(!AvatarMood.idle.showsSymbol)
        #expect(AvatarPainter.symbol(for: .idle, time: 1, moodTime: 1, side: 64) == nil)
    }

    @Test func theSameSeedMovesTheSameWay() {
        let first = run(.answering, seconds: 2, seed: 42).map(\.face)
        let second = run(.answering, seconds: 2, seed: 42).map(\.face)
        #expect(first == second)
    }

    @Test func anOpenMouthPaintsDifferentlyFromAClosedOne() throws {
        let motion = AvatarMotion(mood: .idle, seed: 1)
        var closed = motion.settled().face
        closed.open = 0
        var open = closed
        open.open = 0.8
        let closedImage = try #require(AvatarPainter.face(closed, side: 128))
        let openImage = try #require(AvatarPainter.face(open, side: 128))
        #expect(pixels(closedImage) != pixels(openImage))
    }

    private func pixels(_ image: CGImage) -> [UInt8] {
        var bytes = [UInt8](repeating: 0, count: image.width * image.height * 4)
        let space = CGColorSpace(name: CGColorSpace.sRGB)!
        bytes.withUnsafeMutableBytes { buffer in
            let context = CGContext(data: buffer.baseAddress, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: image.width * 4, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
            context?.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        }
        return bytes
    }

    @Test func theChatPicksTheMoodFromWhatIsHappening() {
        let step = ProcessStep(id: "s", title: "", icon: .point, phase: .waiting, startedAt: .distantPast, endedAt: .distantPast)
        #expect(AvatarMood.chat(line: .thinking, offline: true, awaitingReply: false, composing: false, ownerAwaited: false) == .offline)
        #expect(AvatarMood.chat(line: .thinking, offline: false, awaitingReply: false, composing: true, ownerAwaited: false) == .thinking)
        #expect(AvatarMood.chat(line: .answering, offline: false, awaitingReply: false, composing: false, ownerAwaited: false) == .answering)
        #expect(AvatarMood.chat(line: .waiting(step), offline: false, awaitingReply: false, composing: false, ownerAwaited: false) == .waiting)
        #expect(AvatarMood.chat(line: .finished(steps: [], seconds: 3), offline: false, awaitingReply: false, composing: false, ownerAwaited: true) == .waiting)
        #expect(AvatarMood.chat(line: .finished(steps: [], seconds: 3), offline: false, awaitingReply: true, composing: false, ownerAwaited: false) == .preparing)
        #expect(AvatarMood.chat(line: .finished(steps: [], seconds: 3), offline: false, awaitingReply: false, composing: true, ownerAwaited: false) == .listening)
        #expect(AvatarMood.chat(line: .finished(steps: [], seconds: 3), offline: false, awaitingReply: false, composing: false, ownerAwaited: false) == .finished)
        #expect(AvatarMood.chat(line: .failed(steps: [], seconds: 3, failure: nil), offline: false, awaitingReply: false, composing: false, ownerAwaited: false) == .failed)
        #expect(AvatarMood.chat(line: .stopped(steps: [], seconds: 3), offline: false, awaitingReply: false, composing: false, ownerAwaited: false) == .idle)
        #expect(AvatarMood.chat(line: nil, offline: false, awaitingReply: false, composing: false, ownerAwaited: false) == .idle)
    }
}
