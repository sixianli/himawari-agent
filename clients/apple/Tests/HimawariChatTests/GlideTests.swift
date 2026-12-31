import Foundation
import Testing
@testable import HimawariChat

struct GlideTests {
    private func played(_ glide: Glide, frames: Int = 120, every seconds: Double = 1.0 / 60, toward target: (Int) -> Double) -> [Double] {
        var glide = glide
        return (0..<frames).map { frame in
            glide.step(toward: target(frame), seconds: seconds)
            return glide.position
        }
    }

    @Test func itReachesTheLatestWithoutEverTurningBack() {
        let places = played(Glide(from: 0)) { _ in 200 }
        #expect(zip(places, places.dropFirst()).allSatisfy { $0 <= $1 })
        #expect(places.allSatisfy { $0 <= 200 })
        #expect(abs(places[29] - 200) < 1, "half a second is not enough to arrive")
    }

    @Test func rowsThatArriveOnTheWayOnlyMoveTheEndOfTheSameMotion() {
        let places = played(Glide(from: 0)) { $0 < 6 ? 90 : $0 < 14 ? 134 : 178 }
        #expect(zip(places, places.dropFirst()).allSatisfy { $0 <= $1 })
        #expect(abs(places[119] - 178) < 0.5)
    }

    @Test func theInputBoxClosingOneFrameLaterDoesNotPullTheChatBackDown() {
        let places = played(Glide(from: 0)) { $0 < 1 ? 150 : 32 }
        #expect(zip(places, places.dropFirst()).allSatisfy { $1 - $0 > -0.5 })
        #expect(places.max() ?? 0 < 33)
    }

    @Test func aLateFrameMovesNoFurtherThanTwoFramesWould() {
        var late = Glide(from: 0)
        late.step(toward: 200, seconds: 0.5)
        var onTime = Glide(from: 0)
        onTime.step(toward: 200, seconds: 1.0 / 60)
        onTime.step(toward: 200, seconds: 1.0 / 60)
        #expect(abs(late.position - onTime.position) < 0.001)
    }

    @Test func heightsCorrectedAboveCarryTheMotionAlong() {
        var glide = Glide(from: 0)
        glide.step(toward: 100, seconds: 1.0 / 60)
        let before = glide
        glide.shift(by: 40)
        #expect(glide.position == before.position + 40)
        #expect(glide.velocity == before.velocity)
    }

    @Test func itOnlyStopsWhenItIsThereAndSlow() {
        var glide = Glide(from: 0)
        #expect(!glide.hasArrived(at: 200))
        for _ in 0..<60 { glide.step(toward: 200, seconds: 1.0 / 60) }
        #expect(glide.hasArrived(at: 200))
    }
}

struct RowTravelTests {
    @Test func goingUpAndFallingBackIsCountedApart() {
        var travel = RowTravel()
        for top in [300.0, 260, 220, 250, 240] { travel.saw(top) }
        #expect(travel.up == 90)
        #expect(travel.down == 30)
        #expect(travel.largestStep == 40)
    }
}
