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

    @Test func theIconIsPaintedAtTheSizeItIsShownNotLarger() {
        for points in [DesignTokens.Chat.puckSize, DesignTokens.Chat.puckLargestSize] {
            let pixels = Int((points * 3).rounded())
            let side = AvatarScene.symbolSide(pixels: pixels)
            let shown = Double(pixels) * 1.05 / 4.23
            #expect(Double(side) >= shown, "icon texture \(side) px is smaller than its \(shown) px on screen")
            #expect(Double(side) <= shown * 1.6, "icon texture \(side) px is far larger than its \(shown) px on screen")
        }
    }

    @Test func idleIsNeverFrozenYetStaysDarkAndOnTheGround() {
        let poses = run(.idle, seconds: 20)
        #expect(poses.contains { $0.face.open > 0.36 || $0.face.round > 0.3 || abs($0.face.side) > 0.3 || $0.face.browA > 0.3 || abs($0.face.browLeft - $0.face.browRight) > 0.05 || abs($0.look.x) > 0.6 }, "no small action in 20 seconds of idle")
        #expect(poses.contains { $0.eyeOpenness < 0.3 }, "no blink in 20 seconds")
        #expect(poses.allSatisfy { $0.light.isDark }, "idle lit a glow or pollen behind the flower")
        #expect(poses.allSatisfy { $0.rootY == 0 }, "idle hopped")
        #expect(!AvatarMood.idle.showsSymbol)
        #expect(AvatarPainter.symbol(for: .idle, time: 1, moodTime: 1, side: 64) == nil)
    }

    @Test func sleepingClosesTheEyesFoldsThePetalsAndShowsTheIcon() throws {
        let idle = try #require(run(.idle, seconds: 3).last)
        let asleep = try #require(run(.offline, seconds: 3).last)
        let bend: (AvatarPose) -> Double = { pose in pose.petals.map(\.tilt).reduce(0, +) / Double(pose.petals.count) }
        #expect(asleep.eyeOpenness <= 0.05)
        #expect(bend(asleep) > bend(idle) + 0.6, "the petals did not close while asleep: \(bend(asleep)) against \(bend(idle)) awake")
        #expect(asleep.light.halo > 0.1)
        #expect(asleep.mood.showsSymbol)
        #expect(AvatarPainter.symbol(for: .offline, time: asleep.time, moodTime: asleep.moodTime, side: 64) != nil)
    }

    @Test func finishingHopsOnceAndThrowsSunlight() {
        let poses = run(.finished, seconds: 3)
        let hops = zip([0.0] + poses.map(\.rootY), poses.map(\.rootY)).filter { $0 <= 0 && $1 > 0 }.count
        #expect(hops == 1, "finishing hopped \(hops) times")
        #expect(poses.suffix(60).allSatisfy { $0.light.sun > 0.5 }, "no sunlight behind the finished flower")
        #expect(poses.contains { $0.light.sunMotes.contains { $0.size > 0.05 } })
        #expect(poses.allSatisfy { $0.light.halo <= 0.01 })
        #expect(AvatarPainter.symbol(for: .finished, time: 1, moodTime: 1, side: 64) != nil)
    }

    @Test func preparingNoLongerHopsOnATimer() {
        let poses = run(.preparing, seconds: 5)
        #expect(poses.allSatisfy { $0.rootY == 0 }, "preparing hopped")
        #expect(poses.suffix(60).allSatisfy { $0.light.halo > 0.1 })
    }

    @Test func expressionsSettleWithoutOvershooting() {
        let thinking = run(.thinking, seconds: 3)
        #expect((thinking.map(\.face.side).max() ?? 0) <= 0.905, "the mouth swung past its side and came back")
        let failed = run(.failed, seconds: 3)
        #expect((failed.map(\.face.smile).min() ?? 0) >= -0.905, "the frown went past its target and came back")
        #expect(failed.suffix(60).map(\.face.smile).allSatisfy { abs($0 + 0.9) < 0.01 }, "the lips still tremble when something failed")
        let waiting = run(.waiting, seconds: 3)
        #expect((waiting.map(\.bodyRotation.z).min() ?? 0) >= -0.26 * 0.6 - 0.003, "the head tilt went past its target and came back")
    }

    @Test func everyBusyStateLightsUpBehindTheFlower() {
        for mood in AvatarMood.allCases where mood != .idle && mood != .finished {
            let last = run(mood, seconds: 2).last
            #expect((last?.light.halo ?? 0) > 0.1, "\(mood) has no light behind the flower")
        }
    }

    @Test func iconsUseOnlyWhiteAndTheirDarkOutline() throws {
        for mood in AvatarMood.allCases where mood != .idle {
            for moment in [0.3, 1.1, 2.4] {
                let image = try #require(AvatarPainter.symbol(for: mood, time: moment + 4, moodTime: moment, side: 128))
                let bytes = pixels(image)
                var white = 0
                var stray: [Double] = []
                for at in stride(from: 0, to: bytes.count, by: 4) {
                    let alpha = Double(bytes[at + 3]) / 255
                    guard alpha > 0.3 else { continue }
                    let red = Double(bytes[at]) / 255 / alpha
                    let green = Double(bytes[at + 1]) / 255 / alpha
                    let blue = Double(bytes[at + 2]) / 255 / alpha
                    if alpha > 0.9, min(red, green, blue) > 0.9 { white += 1 }
                    if stray.isEmpty, red - blue > 0.36 || red + 0.04 < green || green + 0.04 < blue { stray = [red, green, blue] }
                }
                #expect(stray.isEmpty, "\(mood) at \(moment)s paints a color that is neither white nor its outline: \(stray)")
                #expect(white > 20, "\(mood) at \(moment)s drew no white icon")
            }
        }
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
