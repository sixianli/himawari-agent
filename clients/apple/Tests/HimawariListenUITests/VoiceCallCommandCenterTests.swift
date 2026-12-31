import Foundation
import HimawariCore
import Testing
@testable import HimawariListenUI

@MainActor
private final class CallCommandLog {
    var ended = 0
    var handled: [VoiceCallCommand] = []
    var hungUp: [String] = []
}

@MainActor
struct VoiceCallCommandCenterTests {
    @Test func aButtonOnACardLeftByAnAppThatDiedTakesTheCardDown() async {
        let log = CallCommandLog()
        let center = VoiceCallCommandCenter(endActivities: { log.ended += 1 })
        await center.perform(.mute)
        await center.perform(.end)
        #expect(log.ended == 2)
    }

    @Test func buttonsReachTheRunningCallAndLeaveTheCardToIt() async {
        let log = CallCommandLog()
        let center = VoiceCallCommandCenter(endActivities: { log.ended += 1 })
        center.handler = { log.handled.append($0) }
        await center.perform(.mute)
        await center.perform(.unmute)
        await center.perform(.end)
        #expect(log.handled == [.mute, .unmute, .end])
        #expect(log.ended == 0)
    }

    @Test func everyStatusHasItsOwnShortWords() {
        let words = VoiceStatus.allCases.map(\.shortText)
        #expect(Set(words).count == words.count)
        #expect(words.allSatisfy { !$0.hasPrefix("live.call.") && $0.count <= 14 })
    }
}

@MainActor
struct PhoneCallCommandTests {
    @Test func hangingUpFromTheCardReachesThatCallOnly() async {
        let center = PhoneCallCommandCenter()
        await center.perform(hangUp: "call-before-setup")
        let log = CallCommandLog()
        center.hangUp = { log.hungUp.append($0) }
        await center.perform(hangUp: "call-1")
        #expect(log.hungUp == ["call-1"])
    }

    @Test func everyPhaseHasItsOwnShortWords() {
        let words = PhoneCallLiveState.Phase.allCases.map(\.shortText)
        #expect(Set(words).count == words.count)
        #expect(words.allSatisfy { !$0.hasPrefix("live.phone.") })
    }
}
