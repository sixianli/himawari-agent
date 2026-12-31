import Foundation
import Testing
@testable import HimawariCore

private final class Heard: @unchecked Sendable {
    private let lock = NSLock()
    private var gone = false
    private var pings = 0

    var silent: Bool { lock.withLock { gone } }
    var pinged: Int { lock.withLock { pings } }
    func leave() { lock.withLock { gone = true } }
    func ping() { lock.withLock { pings += 1 } }
}

struct SocketPulseTests {
    private func wait(until done: @escaping () -> Bool) async {
        for _ in 0 ..< 200 where !done() { try? await Task.sleep(for: .milliseconds(20)) }
    }

    @Test func aConnectionThatStopsAnsweringIsGivenUp() async {
        let heard = Heard()
        let pulse = SocketPulse(every: 0.02, silentTooLong: 0.1, countsBeforeHearing: false, ping: { _ in heard.ping() }, silent: { heard.leave() })
        pulse.heard()
        await wait { heard.silent }
        #expect(heard.silent)
    }

    @Test func reverseAConnectionThatAnswersIsKept() async {
        let heard = Heard()
        let pulse = SocketPulse(every: 0.02, silentTooLong: 2, countsBeforeHearing: false, ping: { answered in heard.ping(); answered() }, silent: { heard.leave() })
        await wait { heard.pinged > 5 }
        pulse.stop()
        #expect(heard.pinged > 5)
        #expect(!heard.silent)
    }

    @Test func reverseAMachineThatWakesLateDoesNotGiveUpAConnectionThatAnswered() async {
        let heard = Heard()
        let pulse = SocketPulse(every: 0.02, silentTooLong: 0.02, ping: { answered in heard.ping(); answered() }, silent: { heard.leave() })
        await wait { heard.pinged > 5 || heard.silent }
        pulse.stop()
        #expect(!heard.silent)
    }

    @Test func reverseABrowserThatIsStillStartingIsWaitedFor() async {
        let heard = Heard()
        let pulse = SocketPulse(every: 0.02, silentTooLong: 0.05, countsBeforeHearing: false, ping: { _ in heard.ping() }, silent: { heard.leave() })
        await wait { heard.pinged > 10 }
        pulse.stop()
        #expect(!heard.silent)
    }
}
