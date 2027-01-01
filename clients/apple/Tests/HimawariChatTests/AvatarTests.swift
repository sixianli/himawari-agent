import CoreGraphics
import Foundation
@testable import HimawariCore
import SceneKit
import simd
import Synchronization
import SwiftUI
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
        let moves: [Double] = zip(values, values.dropFirst()).map { before, after in after - before }
        return zip(moves, moves.dropFirst()).count { before, after in before * after < 0 }
    }

    @Test func theMouthKeepsMovingWhileWritingAnAnswer() {
        let opens = run(.answering, seconds: 30).map(\.face.open)
        #expect(turns(opens) >= 100, "the mouth opened and closed only \(turns(opens)) times in 30 seconds of answering")
        #expect((opens.max() ?? 0) > 0.6)
        #expect(run(.answering, seconds: 3).contains { $0.face.tongue > 0.2 })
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

    @Test @MainActor func himawariIsLargeAtTheLatestMessageAndSmallWhileReadingBack() {
        let sides = ChatPuckSides()
        #expect(TranscriptState().nearLatest, "a chat that just opened is at its latest message")
        #expect(sides.side(atLatest: true) == DesignTokens.Chat.puckSize)
        #expect(sides.side(atLatest: false) == DesignTokens.Chat.puckRestSize)
    }

    @Test func theIconIsPaintedAtTheSizeItIsShownNotLarger() {
        for points in [DesignTokens.Chat.puckSize, DesignTokens.Chat.puckLargestSize] {
            let pixels = Int((points * 3).rounded())
            let side = AvatarScene.symbolSide(pixels: pixels)
            let shown = Double(pixels) * 0.98 / 4.716
            #expect(Double(side) >= shown, "icon texture \(side) px is smaller than its \(shown) px on screen")
            #expect(Double(side) <= shown * 1.6, "icon texture \(side) px is far larger than its \(shown) px on screen")
        }
    }

    @Test func idleIsNeverFrozenYetStaysDarkAndNearTheGround() {
        let poses = run(.idle, seconds: 20)
        #expect(poses.contains { $0.face.open > 0.36 || $0.face.round > 0.3 || abs($0.face.side) > 0.3 || $0.face.browA > 0.3 || abs($0.face.browLeft - $0.face.browRight) > 0.05 || abs($0.look.x) > 0.6 }, "no small action in 20 seconds of idle")
        #expect(poses.contains { $0.eyes.allSatisfy { !$0.isHidden && $0.upper - $0.lower < 0.45 } }, "no blink in 20 seconds")
        #expect(poses.allSatisfy { $0.light.isDark }, "idle lit a glow or pollen behind the flower")
        #expect(poses.allSatisfy { $0.rootY >= 0 && $0.rootY < 0.12 }, "idle left the ground by more than a small skip")
        #expect(!AvatarMood.idle.showsSymbol)
        #expect(AvatarPainter.symbol(for: .idle, time: 1, moodTime: 1, side: 64) == nil)
    }

    @Test func theRestingFlowerHasNineteenUnevenPetalsTwoLeavesAndTurnsALittleToTheLeft() throws {
        let resting = try #require(run(.idle, seconds: 1).last)
        #expect(resting.petals.count == 19)
        #expect(Set(AvatarFlower.rays.map(\.reach)).count >= 12, "the petals are all alike")
        #expect(resting.arms.count == 2)
        #expect(resting.bodyRotation.y < -0.05, "the flower does not turn to the left")
        #expect(resting.eyes.count == 2 && resting.eyes.allSatisfy { !$0.isHidden })
    }

    @Test func sleepingClosesTheEyesFoldsThePetalsAndShowsTheIcon() throws {
        let idle = try #require(run(.idle, seconds: 1).last)
        let asleep = try #require(run(.offline, seconds: 3).last)
        let bend: (AvatarPose) -> Double = { pose in pose.petals.map(\.tilt).reduce(0, +) / Double(pose.petals.count) }
        #expect(asleep.eyes.allSatisfy(\.isHidden) && asleep.face.sleeps)
        #expect(bend(asleep) > bend(idle) + 0.6, "the petals did not close while asleep: \(bend(asleep)) against \(bend(idle)) awake")
        #expect(asleep.light.halo > 0.1)
        #expect(asleep.mood.showsSymbol)
        #expect(AvatarPainter.symbol(for: .offline, time: asleep.time, moodTime: asleep.moodTime, side: 64) != nil)
    }

    @Test func finishingHopsOnceAndThrowsSunlight() {
        let poses = run(.finished, seconds: 3)
        let heights: [Double] = poses.map(\.rootY)
        let earlier: [Double] = [0] + heights
        let hops = zip(earlier, heights).count { before, now in before <= 0 && now > 0 }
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
        let furthest: Double = waiting.map(\.bodyRotation.z).min() ?? 0
        #expect(furthest >= -0.123, "the head tilt went past its target and came back")
    }

    private func strayed(from calm: ClosedRange<Double>, _ values: [Double]) -> Double {
        values.map { max(calm.lowerBound - $0, $0 - calm.upperBound, 0) }.max() ?? 0
    }

    private func outline(_ pose: AvatarPose) -> [Double] {
        [
            pose.headRotation.x, pose.headRotation.y, pose.headRotation.z, pose.headZ, pose.look.x, pose.look.y,
            pose.bodyRotation.x, pose.bodyRotation.y, pose.bodyRotation.z, pose.bodyPosition.x, pose.bodyPosition.y, pose.bodyScale.x, pose.bodyScale.y,
            pose.rootY, pose.cheer, pose.purse, pose.eyeSize,
        ] + pose.eyes.flatMap { [$0.upper, $0.lower] } + pose.arms.flatMap { [$0.out, $0.forward, $0.length, $0.leaf] }
    }

    @Test(arguments: AvatarMood.allCases) func aSlowScreenNeverMakesTheFlowerFlingItsHeadOrFlickerItsEyes(mood: AvatarMood) throws {
        func film(_ framesPerSecond: Double) -> [AvatarPose] {
            let motion = AvatarMotion(mood: .idle, seed: 7)
            motion.set(mood)
            return (0 ..< Int(20 * framesPerSecond)).map { _ in motion.step(1 / framesPerSecond) }
        }
        func blinks(_ poses: [AvatarPose]) -> Int {
            zip(poses, poses.dropFirst()).count { $0.eyes[0].isHidden != $1.eyes[0].isHidden }
        }
        let calm = film(120)
        let ranges = try outline(calm[0]).indices.map { part in
            let values = calm.map { outline($0)[part] }
            return try #require(values.min()) ... #require(values.max())
        }
        for framesPerSecond in [30.0, 24, 22, 20, 15, 8] {
            let poses = film(framesPerSecond)
            for (part, range) in ranges.enumerated() {
                let out = strayed(from: range, poses.map { outline($0)[part] })
                #expect(out < 0.5, "at \(framesPerSecond) frames a second part \(part) went \(out) beyond \(range) while \(mood)")
            }
            #expect(blinks(poses) <= blinks(calm) + 6, "at \(framesPerSecond) frames a second the eyes went away and came back \(blinks(poses)) times while \(mood)")
        }
    }

    @Test func everyBusyStateLightsUpBehindTheFlower() {
        for mood in AvatarMood.allCases where mood != .idle && mood != .finished {
            let last = run(mood, seconds: 2).last
            #expect((last?.light.halo ?? 0) > 0.1, "\(mood) has no light behind the flower")
        }
    }

    @Test func iconsUseOnlyWhiteAndTheirDarkOutline() throws {
        for mood in AvatarMood.allCases where mood.showsSymbol {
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

    private func errands(_ motion: AvatarMotion, seconds: Double) -> [AvatarErrandPose?] {
        (0 ..< Int(seconds * 30)).map { _ in motion.step(1.0 / 30).errand }
    }

    @Test func workingShowsABeeInsteadOfAnIcon() {
        #expect(!AvatarMood.working.showsSymbol)
        #expect(AvatarPainter.symbol(for: .working, time: 1, moodTime: 1, side: 64) == nil)
        let motion = AvatarMotion(mood: .working, seed: 7)
        #expect(errands(motion, seconds: 3).contains { ($0?.bee.position.z ?? -1) > 1 }, "no bee came out in front of the flower")
        for mood in AvatarMood.allCases where mood != .working {
            #expect(errands(AvatarMotion(mood: mood, seed: 7), seconds: 3).allSatisfy { $0 == nil }, "a bee flies during \(mood)")
        }
    }

    @Test func theBeeGoesHomeWithinASecondOfTheWorkEnding() {
        for worked in [0.5, 2.0, 3.6, 5.0] {
            let motion = AvatarMotion(mood: .working, seed: 7)
            #expect(errands(motion, seconds: worked).last.flatMap { $0 } != nil)
            motion.set(.answering)
            #expect(errands(motion, seconds: 1).last.flatMap { $0 } == nil, "the bee is still out a second after \(worked)s of work ended")
        }
    }

    @Test func theBeeFliesWithoutJumping() {
        let motion = AvatarMotion(mood: .working, seed: 7)
        var places = errands(motion, seconds: 16).compactMap { $0?.bee.position }
        motion.set(.thinking)
        places += errands(motion, seconds: 1).compactMap { $0?.bee.position }
        let steps = zip(places, places.dropFirst()).map { a, b -> Double in
            let moved = b - a
            return (moved * moved).sum().squareRoot()
        }
        #expect((steps.max() ?? 9) < 0.45, "the bee jumped \(steps.max() ?? 0) in one frame")
    }

    @Test func aNewStepPutsAwayTheOldThingAtOnceAndFetchesTheNewOne() throws {
        let web = AvatarStep(.globe, .find)
        let mail = AvatarStep(.letter, .read)
        for worked in [0.3, 1.0, 2.5, 4.2, 6.0] {
            let motion = AvatarMotion(mood: .working, seed: 7)
            motion.take(web)
            #expect(Set(errands(motion, seconds: worked).compactMap { $0?.gift?.step }) == [web])
            motion.take(mail)
            let after = errands(motion, seconds: 3).map { $0?.gift?.step }
            let lastOfTheOld = after.lastIndex { $0 == web } ?? -1
            #expect(Double(lastOfTheOld + 1) / 30 <= 0.2, "the old thing stayed \(Double(lastOfTheOld + 1) / 30)s after \(worked)s of the step before")
            #expect(after.contains { $0 == mail }, "the bee never fetched what the new step works on")
        }
    }

    @Test func theSameStepAgainDoesNotStartTheActOver() {
        let one = AvatarMotion(mood: .working, seed: 7)
        let other = AvatarMotion(mood: .working, seed: 7)
        for motion in [one, other] { motion.take(AvatarStep(.paper, .edit)) }
        _ = errands(one, seconds: 2)
        _ = errands(other, seconds: 2)
        other.take(AvatarStep(.paper, .edit))
        #expect(errands(one, seconds: 1).map { $0?.gift?.position } == errands(other, seconds: 1).map { $0?.gift?.position })
    }

    @Test func everyDeedMovesTheFlowerInItsOwnWay() {
        let acts = AvatarDeed.allCases.map { deed -> [Double] in
            let motion = AvatarMotion(mood: .working, seed: 7)
            motion.take(AvatarStep(.paper, deed))
            return (0 ..< 165).flatMap { _ -> [Double] in
                let pose = motion.step(1.0 / 30)
                let gift = pose.errand?.gift
                return [
                    pose.bodyPosition.x, pose.bodyPosition.y, pose.bodyRotation.x, pose.bodyRotation.z, pose.look.x, pose.look.y, pose.face.open, pose.face.smile,
                    gift?.position.x ?? 0, gift?.position.y ?? 0, gift?.position.z ?? 0, gift?.rotation.x ?? 0, gift?.rotation.y ?? 0, gift?.rotation.z ?? 0,
                ]
            }
        }
        for (index, act) in acts.enumerated() {
            for other in acts.indices where other > index {
                let apart = zip(act, acts[other]).map { abs($0 - $1) }.max() ?? 0
                #expect(apart > 0.15, "\(AvatarDeed.allCases[index]) and \(AvatarDeed.allCases[other]) look the same")
            }
        }
    }

    @Test func aStepTheAppDoesNotKnowIsCarriedAsPollen() {
        #expect(AvatarStep(motion: "globe.find") == AvatarStep(.globe, .find))
        for name in [nil, "", "globe", "globe.", ".find", "globe.fly", "rocket.find", "globe.find.twice", "Globe.Find"] {
            #expect(AvatarStep(motion: name) == .unlisted, "\(name ?? "nothing") was read as a motion")
        }
        #expect(AvatarStep.unlisted.thing == .pollen)
    }

    @Test func onlyTheThingInUseIsBuiltAndNothingIsKeptAfterwards() {
        let scene = AvatarScene(pixels: 108)
        let motion = AvatarMotion(mood: .idle, seed: 7)
        scene.apply(motion.step(1.0 / 30))
        #expect(scene.carried == nil)
        let before = nodes(in: scene.scene.rootNode)
        motion.set(.working)
        var most = 0
        for thing in [AvatarThing.globe, .laptop, .letter] {
            motion.take(AvatarStep(thing, .read))
            for _ in 0 ..< 45 { scene.apply(motion.step(1.0 / 30)) }
            #expect(scene.carried == thing)
            most = max(most, nodes(in: scene.scene.rootNode))
        }
        motion.set(.idle)
        for _ in 0 ..< 60 { scene.apply(motion.step(1.0 / 30)) }
        #expect(scene.carried == nil, "the thing is still kept after the work ended")
        #expect(nodes(in: scene.scene.rootNode) < most)
        #expect(nodes(in: scene.scene.rootNode) > before, "the bee itself is kept for the next step")
    }

    private func nodes(in node: SCNNode) -> Int { 1 + node.childNodes.map(nodes).reduce(0, +) }

    @Test func pressingStopNodsQuietlyWithoutTheBee() throws {
        let poses = run(.stopped, seconds: 3)
        #expect(turns(poses.prefix(120).map(\.bodyRotation.x)) >= 2, "stopping did not nod")
        #expect(poses.allSatisfy { $0.errand == nil && $0.rootY < 0.02 })
        #expect(AvatarMood.stopped.showsSymbol)
        #expect(AvatarPainter.symbol(for: .stopped, time: 1, moodTime: 1, side: 64) != nil)
    }

    @Test func aStillFlowerShowsTheThingInItsLeavesForEveryStep() throws {
        for thing in AvatarThing.allCases {
            for deed in AvatarDeed.allCases {
                let motion = AvatarMotion(mood: .working, seed: 7)
                motion.take(AvatarStep(thing, deed))
                let pose = motion.settled()
                let gift = try #require(pose.errand?.gift, "\(thing).\(deed) shows nothing when still")
                #expect(gift.step == AvatarStep(thing, deed))
                #expect(gift.position.z > 0.8 && gift.scale.x > 0.5, "\(thing).\(deed) is hidden when still")
                #expect(pose.look.y < -0.1, "\(thing).\(deed) does not look down at the thing")
            }
        }
        #expect(AvatarMotion(mood: .thinking, seed: 7).settled().errand == nil)
    }

    private func unfinished(_ node: SCNNode) -> Int {
        let shown = node.presentation
        let gaps = [shown.simdPosition - node.simdPosition, shown.simdScale - node.simdScale]
        let finished = gaps.allSatisfy { ($0 * $0).sum() < 1e-8 } && shown.isHidden == node.isHidden
        return (finished ? 0 : 1) + node.childNodes.map(unfinished).reduce(0, +)
    }

    @Test func everyMoveIsFinishedBeforeItReturnsSoSceneKitNeverFinishesItOnAnotherThread() {
        let scene = AvatarScene(pixels: 108)
        #expect(unfinished(scene.scene.rootNode) == 0, "building the flower left changes for another thread to finish")
        for mood in AvatarMood.allCases {
            let motion = AvatarMotion(mood: mood, seed: 7)
            for _ in 0 ..< 6 {
                scene.apply(motion.step(0.2))
                #expect(unfinished(scene.scene.rootNode) == 0, "moving the flower (\(mood)) left changes for another thread to finish")
            }
        }
    }

    private func drawn(_ node: SCNNode) -> (nodes: Int, triangles: Int) {
        guard !node.isHidden else { return (0, 0) }
        let passes = node.castsShadow ? 2 : 1
        let own = node.geometry.map { shape in (passes, passes * shape.elements.map(\.primitiveCount).reduce(0, +)) } ?? (0, 0)
        return node.childNodes.map(drawn).reduce(own) { ($0.0 + $1.0, $0.1 + $1.1) }
    }

    @Test func theFlowerAndItsWorkStayWithinWhatTheFlowerBeforeCost() {
        let scene = AvatarScene(pixels: 108)
        let motion = AvatarMotion(mood: .idle, seed: 7)
        scene.apply(motion.step(1.0 / 30))
        let before = drawn(scene.scene.rootNode)
        #expect(before.nodes <= 88 && before.triangles <= 103_972, "resting draws \(before)")
        motion.set(.working)
        for (index, thing) in AvatarThing.allCases.enumerated() {
            let step = AvatarStep(thing, AvatarDeed.allCases[index % AvatarDeed.allCases.count])
            motion.take(step)
            for _ in 0 ..< 165 {
                scene.apply(motion.step(1.0 / 30))
                let now = drawn(scene.scene.rootNode)
                guard now.nodes > 131 || now.triangles > 120_974 else { continue }
                Issue.record("\(step.name) draws \(now)")
                break
            }
        }
        motion.set(.idle)
        let rested = (0 ..< 180).map { _ -> Int in
            scene.apply(motion.step(1.0 / 30))
            return drawn(scene.scene.rootNode).nodes
        }
        #expect(rested.suffix(120).allSatisfy { $0 <= before.nodes + 2 }, "something is still drawn after the bee left")
    }

    @Test func workingRepaintsTheFaceInFewerThanHalfOfTheFrames() {
        let scene = AvatarScene(pixels: 108)
        let motion = AvatarMotion(mood: .working, seed: 7)
        let frames = 60 * AvatarMotion.framesPerSecond
        for _ in 0 ..< frames { scene.apply(motion.step(1.0 / Double(AvatarMotion.framesPerSecond))) }
        #expect(scene.facePaints < frames / 2, "working repainted the face \(scene.facePaints) times in \(frames) frames")
    }

    @Test func theChatHandsTheBeeTheMotionOfTheStepThatIsRunningNow() {
        let step = ProcessLine.working(.init(activity: .step, text: "在网上搜大阪", icon: "world-search", startedAt: .distantPast))
        #expect(AvatarStep.chat(line: step, motion: "letter.read") == AvatarStep(.letter, .read), "the bee followed the wording or the icon, not the step")
        #expect(AvatarStep.chat(line: step, motion: nil) == .unlisted)
        #expect(AvatarStep.chat(line: .working(.init(activity: .thinking, startedAt: .distantPast)), motion: "letter.read") == .unlisted, "the bee still carries what a finished step worked on")
        #expect(AvatarStep.chat(line: nil, motion: "letter.read") == .unlisted)
    }

    @Test func theChatPicksTheMoodFromWhatIsHappening() {
        func working(_ activity: ProcessLine.Doing.Activity) -> ProcessLine {
            .working(ProcessLine.Doing(activity: activity, startedAt: .distantPast))
        }
        #expect(AvatarMood.chat(line: working(.thinking), offline: true, awaitingReply: false, composing: false, ownerAwaited: false) == .offline)
        #expect(AvatarMood.chat(line: working(.thinking), offline: false, awaitingReply: false, composing: true, ownerAwaited: false) == .thinking)
        #expect(AvatarMood.chat(line: working(.answering), offline: false, awaitingReply: false, composing: false, ownerAwaited: false) == .answering)
        #expect(AvatarMood.chat(line: working(.step), offline: false, awaitingReply: false, composing: false, ownerAwaited: false) == .working)
        #expect(AvatarMood.chat(line: working(.stalled), offline: false, awaitingReply: false, composing: false, ownerAwaited: false) == .preparing)
        #expect(AvatarMood.chat(line: .queued, offline: false, awaitingReply: false, composing: false, ownerAwaited: false) == .preparing)
        #expect(AvatarMood.chat(line: .waiting, offline: false, awaitingReply: false, composing: false, ownerAwaited: false) == .waiting)
        #expect(AvatarMood.chat(line: .done, offline: false, awaitingReply: false, composing: false, ownerAwaited: true) == .waiting)
        #expect(AvatarMood.chat(line: .done, offline: false, awaitingReply: true, composing: false, ownerAwaited: false) == .preparing)
        #expect(AvatarMood.chat(line: .done, offline: false, awaitingReply: false, composing: true, ownerAwaited: false) == .listening)
        #expect(AvatarMood.chat(line: .done, offline: false, awaitingReply: false, composing: false, ownerAwaited: false) == .finished)
        #expect(AvatarMood.chat(line: .failed(RunFailure(reasonCode: "PI_MODEL_ERROR", triedAgain: false)), offline: false, awaitingReply: false, composing: false, ownerAwaited: false) == .failed)
        #expect(AvatarMood.chat(line: .stopped, offline: false, awaitingReply: false, composing: false, ownerAwaited: false) == .stopped)
        #expect(AvatarMood.chat(line: .stopped, offline: false, awaitingReply: true, composing: false, ownerAwaited: false) == .preparing)
        #expect(AvatarMood.allCases.filter(\.passes) == [.finished, .failed, .stopped])
        #expect(!AvatarMood.working.passes)
        #expect(AvatarMood.chat(line: nil, offline: false, awaitingReply: false, composing: false, ownerAwaited: false) == .idle)
    }
}

@MainActor
struct AvatarPlaybackTests {
    private struct Shape: Equatable {
        let position: SIMD3<Float>
        let turned: SIMD4<Float>
        let scale: SIMD3<Float>
        let hidden: Bool
    }

    private func shapes(_ node: SCNNode) -> [Shape] {
        [Shape(position: node.simdPosition, turned: node.simdOrientation.vector, scale: node.simdScale, hidden: node.isHidden)]
            + node.childNodes.flatMap(shapes)
    }

    private func shapes(in view: SCNView) throws -> [Shape] {
        shapes(try #require(view.scene).rootNode)
    }

    private nonisolated static func draw(_ frames: Range<Int>, with driver: AvatarDriver) {
        let renderer = SCNRenderer(device: nil, options: nil)
        let scene = SCNScene()
        let delegate: any SCNSceneRendererDelegate = driver
        for frame in frames {
            let time = Double(frame) / Double(AvatarMotion.framesPerSecond)
            delegate.renderer?(renderer, updateAtTime: time)
            delegate.renderer?(renderer, didRenderScene: scene, atTime: time)
        }
    }

    private func flower(_ mood: AvatarMood) -> (view: SCNView, driver: AvatarDriver) {
        let view = SCNView(frame: CGRect(x: 0, y: 0, width: 87, height: 87), options: nil)
        let driver = AvatarDriver(mood: mood, pixels: 174)
        AvatarPlayback.prepare(view, driver: driver)
        return (view, driver)
    }

    @Test func askingForAStillFlowerLeavesTheMovingToTheNextDrawnFrame() throws {
        let (view, driver) = flower(.thinking)
        AvatarPlayback.run(view, driver: driver, still: false, shown: true)
        Self.draw(0 ..< 45, with: driver)
        let moving = try shapes(in: view)

        AvatarPlayback.run(view, driver: driver, still: true, shown: true)
        #expect(try shapes(in: view) == moving, "the main thread moved the flower while the rendering thread may be drawing it")

        Self.draw(45 ..< 46, with: driver)
        let still = try shapes(in: view)
        #expect(still != moving, "the flower never settled into its still pose")

        Self.draw(46 ..< 76, with: driver)
        #expect(try shapes(in: view) == still, "a still flower kept moving")
    }

    @Test func drawingStopsOnlyAfterTheStillFrameIsOnScreen() async throws {
        let (view, driver) = flower(.thinking)
        AvatarPlayback.run(view, driver: driver, still: true, shown: true)
        #expect(view.isPlaying, "drawing stopped before the still frame was drawn")
        #expect(AvatarPlayback.waitsForAStillFrame(driver), "a screenshot could be taken of an empty circle")

        Self.draw(0 ..< 1, with: driver)
        for _ in 0 ..< 100 where view.isPlaying { await Task.yield() }
        #expect(!view.isPlaying, "a still flower keeps being drawn")
        #expect(!view.rendersContinuously, "a still flower keeps being drawn")
        #expect(!AvatarPlayback.waitsForAStillFrame(driver), "the screenshot waits for a flower that is already drawn")

        AvatarPlayback.run(view, driver: driver, still: false, shown: true)
        Self.draw(1 ..< 10, with: driver)
        for _ in 0 ..< 100 { await Task.yield() }
        #expect(view.isPlaying, "the flower did not start moving again")

        AvatarPlayback.run(view, driver: driver, still: true, shown: true)
        AvatarPlayback.end(view, driver: driver)
        #expect(!AvatarPlayback.waitsForAStillFrame(driver), "the screenshot waits for a flower that was taken away")
    }

    @Test func aStillFlowerShowsANewMood() throws {
        let (view, driver) = flower(.idle)
        AvatarPlayback.run(view, driver: driver, still: true, shown: true)
        Self.draw(0 ..< 2, with: driver)
        let idle = try shapes(in: view)

        driver.want(.offline)
        AvatarPlayback.run(view, driver: driver, still: true, shown: true)
        Self.draw(2 ..< 3, with: driver)
        #expect(try shapes(in: view) != idle, "a still flower kept showing the old mood")
    }

    @Test func aStillFlowerShowsWhatTheBeeNowCarries() throws {
        let (view, driver) = flower(.working)
        AvatarPlayback.run(view, driver: driver, still: true, shown: true)
        Self.draw(0 ..< 2, with: driver)
        let pollen = try shapes(in: view)

        driver.want(.working, doing: .unlisted)
        AvatarPlayback.run(view, driver: driver, still: true, shown: true)
        Self.draw(2 ..< 3, with: driver)
        #expect(try shapes(in: view) == pollen, "a still flower changed although nothing changed")

        driver.want(.working, doing: AvatarStep(.globe, .find))
        AvatarPlayback.run(view, driver: driver, still: true, shown: true)
        Self.draw(3 ..< 4, with: driver)
        #expect(try shapes(in: view) != pollen, "a still flower kept showing the thing carried for the tool before")
    }

    @Test func openingAndClosingPagesWhileTheFlowerIsDrawnDoesNotCrash() async throws {
        let (view, driver) = flower(.answering)
        let frames = FrameCount()
        let enough = 600
        let drawing = Task.detached {
            while !frames.isStopped {
                let frame = frames.next()
                Self.draw(frame ..< frame + 1, with: driver)
            }
        }
        var turn = 0
        while frames.drawn < enough || turn < enough {
            driver.want(AvatarMood.allCases[turn % AvatarMood.allCases.count], doing: AvatarStep(AvatarThing.allCases[turn % AvatarThing.allCases.count], AvatarDeed.allCases[turn % AvatarDeed.allCases.count]))
            AvatarPlayback.run(view, driver: driver, still: turn.isMultiple(of: 2), shown: true)
            turn += 1
            await Task.yield()
        }
        frames.stop()
        await drawing.value

        AvatarPlayback.run(view, driver: driver, still: true, shown: true)
        let last = frames.drawn
        Self.draw(last ..< last + 1, with: driver)
        let still = try shapes(in: view)
        Self.draw(last + 1 ..< last + 10, with: driver)
        #expect(try shapes(in: view) == still)
    }

    #if os(macOS)
    private func surface(in view: NSView) -> SCNView? {
        (view as? SCNView) ?? view.subviews.lazy.compactMap { surface(in: $0) }.first
    }

    private func waitUntil(_ reached: () throws -> Bool) async throws {
        while try !reached() { try await Task.sleep(for: .milliseconds(5)) }
    }

    @Test(.timeLimit(.minutes(2))) func onScreenTheFlowerStopsWhenCoveredOrScrolledAndMovesAgainAfterwards() async throws {
        _ = NSApplication.shared
        let host = NSHostingView(rootView: AvatarCanvas(look: .sunflower, mood: .thinking, step: .unlisted, still: false, pixels: 174))
        host.frame = NSRect(x: 0, y: 0, width: 87, height: 87)
        let window = NSWindow(contentRect: host.frame, styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = host
        window.orderFrontRegardless()
        defer { window.close() }
        host.layoutSubtreeIfNeeded()
        let view = try #require(surface(in: host))

        for scrolled in [false, true, false] {
            host.rootView = AvatarCanvas(look: .sunflower, mood: .thinking, step: .unlisted, still: false, pixels: 174)
            var last = try shapes(in: view)
            var moves = 0
            try await waitUntil {
                let now = try shapes(in: view)
                if now != last { moves += 1 }
                last = now
                return moves >= 20
            }
            #expect(view.isPlaying)

            host.rootView = AvatarCanvas(look: .sunflower, mood: .thinking, step: .unlisted, still: !scrolled, paused: scrolled, pixels: 174)
            try await waitUntil { !view.isPlaying && !view.rendersContinuously }
        }
    }
    #endif
}

private final class FrameCount: Sendable {
    private let count = Atomic(0)
    private let stopped = Atomic(false)

    var drawn: Int { count.load(ordering: .relaxed) }
    var isStopped: Bool { stopped.load(ordering: .relaxed) }

    func next() -> Int { count.wrappingAdd(1, ordering: .relaxed).oldValue }
    func stop() { stopped.store(true, ordering: .relaxed) }
}
