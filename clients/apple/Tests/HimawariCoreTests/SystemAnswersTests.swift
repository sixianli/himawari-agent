import Foundation
import Synchronization
import Testing
@testable import HimawariCore

private final class SystemState: Sendable {
    let now: Mutex<DevicePermissionStatus>
    let windows = Mutex(0)

    init(_ status: DevicePermissionStatus) { now = Mutex(status) }

    func read() -> DevicePermissionStatus { now.withLock { $0 } }
    func become(_ status: DevicePermissionStatus) { now.withLock { $0 = status } }
    func opened() { windows.withLock { $0 += 1 } }
}

@Suite struct SystemAnswersTests {
    @Test func aRefusalCountsAtOnceWhileTheSystemStillSaysNotAsked() async {
        let answers = SystemAnswers()
        let system = SystemState(.notDetermined)
        let after = await answers.ask("calendar", system: { system.read() }) { system.opened(); return false }
        #expect(after == .denied)
        #expect(answers.status(of: "calendar", system: system.read()) == .denied)
        #expect(answers.status(of: "reminders", system: .notDetermined) == .notDetermined)
    }

    @Test func allowingCountsAtOnceWhileTheSystemStillSaysNotAsked() async {
        let answers = SystemAnswers()
        let system = SystemState(.notDetermined)
        let after = await answers.ask("calendar", system: { system.read() }) { system.opened(); return true }
        #expect(after == .authorized)
        #expect(answers.status(of: "calendar", system: system.read()) == .authorized)
        system.become(.denied)
        #expect(answers.status(of: "calendar", system: system.read()) == .denied)
    }

    @Test func aWindowThatEndsInAnErrorIsNotAPermission() async {
        let answers = SystemAnswers()
        let after = await answers.ask("contacts", system: { .notDetermined }) { throw CancellationError() }
        #expect(after == .denied)
    }

    @Test func turningItOnInTheSettingsAfterRefusingCounts() async {
        let answers = SystemAnswers()
        let system = SystemState(.notDetermined)
        _ = await answers.ask("calendar", system: { system.read() }) { false }
        system.become(.authorized)
        #expect(answers.status(of: "calendar", system: system.read()) == .authorized)
        system.become(.notDetermined)
        #expect(answers.status(of: "calendar", system: system.read()) == .notDetermined)
    }

    @Test func allowingIsWhatTheSystemSaysAndNoSecondWindowOpens() async {
        let answers = SystemAnswers()
        let system = SystemState(.notDetermined)
        for _ in 0 ..< 2 {
            let after = await answers.ask("calendar", system: { system.read() }) {
                system.opened()
                system.become(.authorized)
                return true
            }
            #expect(after == .authorized)
        }
        #expect(system.windows.withLock { $0 } == 1)
    }

    @Test func backFromTheSettingsTheSystemIsAskedAgainBecauseThisLaunchStillReadsNotAsked() async {
        let answers = SystemAnswers()
        let system = SystemState(.notDetermined)
        _ = await answers.ask("calendar", system: { system.read() }) { false }
        #expect(answers.status(of: "calendar", system: system.read()) == .denied)
        let after = await answers.ask("calendar", system: { system.read() }) { true }
        #expect(after == .authorized)
        #expect(answers.status(of: "calendar", system: system.read()) == .authorized)
    }
}
