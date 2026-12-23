import Foundation
import Testing
@testable import HimawariCore

@Suite("What the browser picture says about Himawari")
struct BrowserLiveStandingTests {
    private func run(_ id: String, _ status: String) -> ThreadRunSummary {
        ThreadRunSummary(runId: id, revision: 1, status: status)
    }

    private func standing(_ runs: [ThreadRunSummary], answering: Bool = false, waiting: Set<String> = []) -> BrowserLiveStanding {
        BrowserLiveStanding(runs: runs, answering: answering, waitsForOwner: waiting.contains)
    }

    @Test("a running step is Himawari at work, and a step that waits for a card waits for the owner")
    func workingOrWaiting() {
        #expect(standing([run("a", "running")]) == .working)
        #expect(standing([run("a", "running")], waiting: ["a"]) == .waitingForOwner)
        #expect(standing([run("a", "awaiting_approval")]) == .waitingForOwner)
    }

    @Test("a message on its way counts as Himawari at work before its run exists")
    func answeringBeforeTheRun() {
        #expect(standing([run("a", "completed")], answering: true) == .working)
    }

    @Test("new work in the same chat shows while an older card still waits")
    func newerWorkWins() {
        #expect(standing([run("a", "awaiting_approval"), run("b", "running")]) == .working)
        #expect(standing([run("a", "awaiting_approval"), run("b", "completed")]) == .waitingForOwner)
    }

    @Test("only the owner's stop reads as stopped; a finished or failed run is just not at work")
    func endings() {
        #expect(standing([run("a", "completed"), run("b", "cancelled")]) == .stopped)
        #expect(standing([run("a", "cancelled"), run("b", "completed")]) == .idle)
        #expect(standing([run("a", "failed")]) == .idle)
        #expect(standing([]) == .idle)
    }

    @Test("stop reaches the run at work first, then the one that waits, and nothing once all ended")
    func whichRunStops() {
        #expect([run("a", "awaiting_approval"), run("b", "running")].stoppable?.runId == "b")
        #expect([run("a", "awaiting_approval"), run("b", "completed")].stoppable?.runId == "a")
        #expect([run("a", "completed"), run("b", "cancelled")].stoppable == nil)
    }
}
