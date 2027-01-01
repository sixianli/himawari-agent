import HimawariCore
import Testing
@testable import HimawariListenUI

@MainActor
private final class TalkLog {
    var talked = 0
    var resumed = 0
}

@MainActor
struct StandbyCommandCenterTests {
    @Test func askedToTalkBeforeTheAppIsSetUpItWaitsForIt() async {
        let log = TalkLog()
        let center = StandbyCommandCenter(waits: Array(repeating: .milliseconds(5), count: 400))
        async let answered = center.talk()
        await Task.yield()
        center.commands = StandbyCommandCenter.Commands(talk: { log.talked += 1; return true }, resume: { log.resumed += 1 })
        #expect(await answered)
        #expect(log.talked == 1)
        await center.resume()
        #expect(log.resumed == 1)
    }

    @Test func anAppThatNeverComesUpAnswersThatNobodyIsTalking() async {
        let center = StandbyCommandCenter(waits: [.milliseconds(1)])
        #expect(await !center.talk())
    }

    @Test func everyReasonStandbyStoppedHasItsOwnWords() {
        let reasons = [StandbyTrouble.microphone, .notAllowed, .lowPower, .hot].map(StandbyLiveState.reason)
        #expect(Set(reasons).count == 4)
        #expect(reasons.allSatisfy { !$0.hasPrefix("live.standby.") })
    }

    @Test func theCardSaysWhetherTheAnswerIsInTheEarsOrOutLoud() {
        #expect(StandbyLiveState(.talking, call: .speaking, ears: true)?.detail != StandbyLiveState(.talking, call: .speaking, ears: false)?.detail)
    }
}
