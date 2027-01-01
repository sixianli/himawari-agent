import Foundation
@testable import HimawariCore
import SceneKit
import simd
import Testing
@testable import HimawariDesign

struct AvatarPaperTests {
    private static let cat = ShownLook(id: "cat", files: Dictionary(uniqueKeysWithValues: LookPicture.allCases.map { ($0, URL(fileURLWithPath: "/looks/\($0.rawValue).webp")) }))

    private func pictures(_ mood: AvatarMood, seconds: Double) -> [LookPicture] {
        let motion = AvatarMotion(mood: .idle, seed: 7)
        motion.set(mood)
        return (0 ..< Int(seconds * 30)).map { _ in LookPicture(motion.step(1.0 / 30)) }
    }

    private func shownNodes(_ node: SCNNode) -> Int {
        node.isHidden ? 0 : 1 + node.childNodes.map(shownNodes).reduce(0, +)
    }

    @Test func everyMoodHasItsOwnPicture() {
        let wanted: [AvatarMood: LookPicture] = [.listening: .listen, .thinking: .think, .waiting: .ask, .finished: .cheer, .failed: .sad, .offline: .sleep]
        for (mood, picture) in wanted {
            #expect(Set(pictures(mood, seconds: 4)) == [picture], "\(mood) does not keep showing \(picture)")
        }
    }

    @Test func restingBlinksAndNothingElse() {
        let seen = pictures(.idle, seconds: 30)
        #expect(Set(seen) == [.idle, .blink])
        #expect(seen.count { $0 == .idle } > seen.count / 2, "it kept its eyes shut most of the time")
    }

    @Test func talkingMovesTheMouthBetweenThreePictures() {
        let seen = pictures(.answering, seconds: 10)
        #expect(Set(seen) == [.idle, .talk1, .talk2])
        #expect(zip(seen, seen.dropFirst()).count { $0 != $1 } > 30, "the mouth hardly moved")
    }

    @Test func theHandsOpenOnlyWhileTheBeeHasLetGoOfTheThing() {
        let motion = AvatarMotion(mood: .idle, seed: 7)
        motion.take(AvatarStep(.globe, .find))
        motion.set(.working)
        var held = 0
        for _ in 0 ..< 300 {
            let pose = motion.step(1.0 / 30)
            let landed = pose.errand?.gift.map { !$0.isHeld } ?? false
            #expect((LookPicture(pose) == .hold) == landed)
            if landed { held += 1 }
        }
        #expect(held > 60, "the thing was hardly ever in its hands")
    }

    @Test func aStillFrameOfEveryStepShowsOpenHands() {
        for deed in AvatarDeed.allCases {
            let motion = AvatarMotion(mood: .working, seed: 7)
            motion.take(AvatarStep(.letter, deed))
            #expect(LookPicture(motion.settled()) == .hold, "\(deed) stands still without open hands")
        }
    }

    @Test func aPictureFadesInAndThenTheOldOneIsGone() {
        var fade = AvatarPaperFade(.idle)
        fade.show(.think, at: 1, talking: false)
        #expect(fade.leaving == .idle && fade.opacity(at: 1) == 0 && fade.leavingOpacity(at: 1) == 1)
        fade.show(.think, at: 1.1, talking: false)
        #expect(fade.opacity(at: 1.1) == 1)
        fade.show(.think, at: 1.16, talking: false)
        #expect(fade.shown == .think && fade.leaving == nil && fade.opacity(at: 1.16) == 1)
        fade.show(.sad, at: 2, talking: false)
        fade.settle(on: .sad)
        #expect(fade.leaving == nil && fade.opacity(at: 2) == 1, "a still frame stays half faded")
    }

    @Test func itNeverTipsOrStretchesSoFarThatTheCutEdgeShows() {
        for mood in AvatarMood.allCases {
            let motion = AvatarMotion(mood: .idle, seed: 7)
            motion.set(mood)
            for _ in 0 ..< 600 {
                let stance = AvatarPaperStance(motion.step(1.0 / 30))
                let foot = AvatarPaper.height * 0.5 * stance.lean * stance.lean / 2
                #expect(foot < AvatarPaper.overdraw, "\(mood) lifts the cut edge into the circle")
                #expect(stance.tall > 0.76 && stance.tall < 1.06, "\(mood) stretches to \(stance.tall)")
            }
        }
    }

    @Test func wearingALookHidesTheFlowerKeepsTheBeeAndComesBack() {
        let scene = AvatarScene(pixels: 108)
        let motion = AvatarMotion(mood: .idle, seed: 7)
        scene.apply(motion.step(1.0 / 30))
        let flower = shownNodes(scene.scene.rootNode)
        #expect(scene.paperPicture == nil)
        scene.wear(Self.cat)
        scene.apply(motion.step(1.0 / 30))
        #expect(scene.worn == Self.cat && scene.paperPicture == .idle)
        #expect(shownNodes(scene.scene.rootNode) < flower / 2, "the flower is still drawn behind the picture")
        let changes = scene.faceChanges
        motion.take(AvatarStep(.letter, .read))
        motion.set(.working)
        for _ in 0 ..< 60 { scene.apply(motion.step(1.0 / 30)) }
        #expect(scene.carried == .letter && scene.paperPicture == .hold)
        #expect(scene.faceChanges == changes, "the hidden flower keeps painting its face")
        motion.set(.idle)
        scene.wear(.sunflower)
        for _ in 0 ..< 60 { scene.apply(motion.step(1.0 / 30)) }
        #expect(scene.paperPicture == nil)
        #expect(shownNodes(scene.scene.rootNode) > flower * 3 / 4)
    }

    @Test func someoneWhoChangedNothingSeesTheSameFlower() {
        let scene = AvatarScene(pixels: 108, look: .sunflower)
        #expect(scene.worn == .sunflower && scene.paperPicture == nil)
        #expect(AvatarDriver(mood: .idle, pixels: 108).scene.rootNode.childNodes.count == scene.scene.rootNode.childNodes.count)
    }
}
