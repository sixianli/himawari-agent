import HimawariCore
import Testing
@testable import HimawariListenUI

struct PhoneErrandIslandTests {
    private static let phases: [PhoneErrandLiveState.Phase] = [.working, .watching, .yours, .done, .stopped]

    @Test func theSmallestIslandSaysHowFarItIsAndWhoseTurnItIs() {
        let words = Self.phases.map { PhoneErrandLiveState($0, "正在找", step: $0.isUnderWay ? 12 : nil).tiny }
        #expect(words.allSatisfy { $0?.isEmpty == false && $0?.hasPrefix("live.errand.") == false })
        #expect(words.first??.contains("12") == true)
        #expect(Set(words).count == 4)
    }

    @Test func beforeTheFirstStepItStillSaysSomething() {
        #expect(PhoneErrandLiveState(.working, "正在叫醒").tiny?.isEmpty == false)
    }

    @Test func sharedButNotWatchingSaysNothingToDo() {
        #expect(PhoneErrandLiveState(.resting, "").tiny == nil)
    }
}
