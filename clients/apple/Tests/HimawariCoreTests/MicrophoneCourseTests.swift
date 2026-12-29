@testable import HimawariCore
import Testing

private struct StagedPhone {
    enum Echo {
        case stopsOnceAfterEveryBuild
        case refusesToStart
        case givesZeros
        case givesNothing
    }

    var echo: Echo
    var plainWorks = true
    var builds: [MicrophoneCourse.Way] = []
    var running = false
    var way: MicrophoneCourse.Way?
    private var stopsInMs: Int?
    private var soundInMs = 0

    init(echo: Echo, plainWorks: Bool = true) {
        self.echo = echo
        self.plainWorks = plainWorks
    }

    mutating func build(_ way: MicrophoneCourse.Way) -> Bool {
        builds.append(way)
        self.way = way
        soundInMs = 100
        running = way == .processed ? echo != .refusesToStart : plainWorks
        stopsInMs = way == .processed && echo == .stopsOnceAfterEveryBuild ? 60 : nil
        return running
    }

    mutating func restart() {
        running = true
        soundInMs = 100
    }

    mutating func pass(_ ms: Int) -> [Float] {
        if let left = stopsInMs {
            stopsInMs = left > ms ? left - ms : nil
            if left <= ms { running = false }
        }
        guard running else { return [] }
        soundInMs -= ms
        guard soundInMs <= 0 else { return [] }
        if way == .direct { return [0.01] }
        return switch echo {
        case .stopsOnceAfterEveryBuild: [0.01]
        case .givesZeros: [0, 0]
        case .givesNothing, .refusesToStart: []
        }
    }
}

@Suite struct MicrophoneCourseTests {
    private let tickMs = 20

    private func call(on phone: inout StagedPhone, seconds: Int = 10) -> (course: MicrophoneCourse, answer: MicrophoneCourse.Step?, afterMs: Int) {
        var course = MicrophoneCourse(way: .processed)
        var next: MicrophoneCourse.Step? = .build(.processed)
        for passed in stride(from: 0, to: seconds * 1000, by: tickMs) {
            while let step = next {
                next = nil
                switch step {
                case let .build(way): if !phone.build(way) { next = course.failed("build-refused--10875") }
                case .restart: phone.restart()
                case .hears, .deaf: return (course, step, passed)
                }
            }
            next = course.tick(phone.pass(tickMs), passedMs: tickMs, muted: false, running: phone.running)
        }
        return (course, nil, seconds * 1000)
    }

    @Test func anEngineTheSystemStopsIsStartedAgainInsteadOfBuiltAgain() {
        var phone = StagedPhone(echo: .stopsOnceAfterEveryBuild)
        let (course, answer, afterMs) = call(on: &phone)
        #expect(answer == .hears)
        #expect(phone.builds == [.processed])
        #expect(course.restarts == 1)
        #expect(afterMs < 1_000)
    }

    @Test func buildingItAgainAfterEveryStopNeverHearsAnything() {
        var phone = StagedPhone(echo: .stopsOnceAfterEveryBuild)
        _ = phone.build(.processed)
        var heard = false
        for _ in 0 ..< 1_250 {
            if !phone.pass(tickMs).isEmpty { heard = true }
            if !phone.running { _ = phone.build(.processed) }
        }
        #expect(!heard)
        #expect(phone.builds.count > 100)
    }

    @Test func echoCancellingThatCannotStartOrStaysSilentGivesWayToThePlainMicrophone() {
        for echo in [StagedPhone.Echo.refusesToStart, .givesZeros, .givesNothing] {
            var phone = StagedPhone(echo: echo)
            let (course, answer, afterMs) = call(on: &phone)
            #expect(answer == .hears)
            #expect(phone.builds == [.processed, .direct])
            #expect(course.way == .direct)
            #expect(afterMs < 3_000)
        }
    }

    @Test func aPhoneWithoutAnyWorkingMicrophoneIsSaidSoWithinSixSecondsAndWhy() {
        var phone = StagedPhone(echo: .refusesToStart, plainWorks: false)
        let (course, answer, afterMs) = call(on: &phone)
        #expect(answer == .deaf)
        #expect(afterMs < 6_000)
        #expect(course.report == "direct-nothing-restarts-0-build-refused--10875")
    }

    @Test func aQuietRoomIsNotADeadMicrophone() {
        var course = MicrophoneCourse(way: .processed)
        #expect(course.tick([0, 0], passedMs: tickMs, muted: false, running: true) == nil)
        #expect(course.tick([0, 0.00002], passedMs: tickMs, muted: false, running: true) == .hears)
        #expect((0 ..< 500).allSatisfy { _ in course.tick([0, 0], passedMs: tickMs, muted: false, running: true) == nil })
    }

    @Test func aMutedMicrophoneIsNotBlamed() {
        var course = MicrophoneCourse(way: .processed)
        #expect((0 ..< 500).allSatisfy { _ in course.tick([0], passedMs: tickMs, muted: true, running: true) == nil })
        #expect(course.tick([0.1], passedMs: tickMs, muted: false, running: true) == .hears)
    }

    @Test func anEngineStoppedInTheMiddleOfACallIsStartedAgainAndHeardAgain() {
        var course = MicrophoneCourse(way: .processed)
        #expect(course.tick([0.1], passedMs: tickMs, muted: false, running: true) == .hears)
        var steps: [MicrophoneCourse.Step] = []
        for _ in 0 ..< 20 { if let step = course.tick([], passedMs: tickMs, muted: false, running: false) { steps.append(step) } }
        #expect(steps == [.restart])
        #expect(course.tick([0.1], passedMs: tickMs, muted: false, running: true) == .hears)
    }

    @Test func whatThePhoneReportsAboutItselfNeverCarriesWords() {
        let condition = VoiceGearCondition(microphone: "processed-48000-1-heard-0", words: "failed-听写 SFSpeechErrorDomain 5")
        #expect(condition.microphone == "processed-48000-1-heard-0")
        #expect(condition.words == "failed----SFSpeechErrorDomain-5")
        #expect(VoiceGearCondition.plain("听写") == "unknown")
        #expect(VoiceGearCondition.plain(String(repeating: "a", count: 300)).count == VoiceGearCondition.longest)
    }
}
