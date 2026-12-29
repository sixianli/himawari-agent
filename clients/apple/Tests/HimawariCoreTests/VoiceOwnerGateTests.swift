import Foundation
@testable import HimawariCore
import Testing

@Suite struct VoiceOwnerGateTests {
    private struct Course {
        var sound: [Float] = []
        var decided: [VoiceOwnerGate.Speaker] = []
        var ended: [VoiceOwnerGate.Speaker] = []
        var asked = 0
        var began = 0
        var releasedMs: [Int] = []
    }

    private static let voice: Float = 0.1

    private func tone(_ seconds: Double, _ level: Float = voice) -> [Float] {
        (0 ..< Int(seconds * 16_000)).map { level * ($0 % 2 == 0 ? 1 : -1) }
    }

    private func run(_ sound: [Float], likeness: (Int) -> Float?, gate: inout VoiceOwnerGate) -> Course {
        var course = Course()
        var questions: [Int] = []
        func follow(_ steps: [VoiceOwnerGate.Step]) {
            for step in steps {
                switch step {
                case let .sound(more): course.sound += more
                case .someoneSpeaks: course.began += 1
                case let .ask(question):
                    course.asked += 1
                    questions.append(question.id)
                case let .decided(speaker, _): course.decided.append(speaker)
                case let .ended(speaker, _, _): course.ended.append(speaker)
                }
            }
        }
        for start in stride(from: 0, to: sound.count, by: 777) {
            follow(gate.take(Array(sound[start ..< min(sound.count, start + 777)])))
            while !questions.isEmpty { follow(gate.judged(questions.removeFirst(), likeness: likeness(course.asked))) }
            course.releasedMs.append(course.sound.count / 16)
        }
        follow(gate.finish())
        return course
    }

    private func silent(_ sound: [Float]) -> Bool { sound.allSatisfy { $0 == 0 } }

    private func same(_ one: [Float], _ other: [Float]) -> Bool { one == other }

    @Test func soundOfTheOwnerPassesUnchanged() {
        var gate = VoiceOwnerGate()
        let sound = tone(1, 0) + tone(3) + tone(1, 0)
        let course = run(sound, likeness: { _ in 0.6 }, gate: &gate)
        #expect(same(course.sound, sound))
        #expect(course.decided == [.owner])
        #expect(course.ended == [.owner])
    }

    @Test func soundOfSomeoneElseBecomesSilenceOfTheSameLength() {
        var gate = VoiceOwnerGate()
        let sound = tone(1, 0) + tone(3) + tone(1, 0)
        let course = run(sound, likeness: { _ in 0.05 }, gate: &gate)
        #expect(course.sound.count == sound.count)
        #expect(silent(Array(course.sound)))
        #expect(course.decided == [.other])
        #expect(gate.speaker(fromMs: 1_000, toMs: 4_000) == .other)
    }

    @Test func fewWordsAreTheOwnersWithoutAsking() {
        var gate = VoiceOwnerGate()
        let sound = tone(1, 0) + tone(0.4) + tone(1, 0)
        let course = run(sound, likeness: { _ in 0 }, gate: &gate)
        #expect(course.asked == 0)
        #expect(same(course.sound, sound))
        #expect(course.ended == [.owner])
    }

    @Test func doubtIsSettledForTheOwnerWithinTwoSeconds() {
        var gate = VoiceOwnerGate()
        let sound = tone(1, 0) + tone(4) + tone(1, 0)
        let course = run(sound, likeness: { _ in 0.33 }, gate: &gate)
        #expect(same(course.sound, sound))
        #expect(course.decided == [.owner])
        #expect(gate.speaker(fromMs: 1_000, toMs: 2_000) == .owner)
    }

    @Test func judgementThatFailsKeepsTheOwnersWords() {
        var gate = VoiceOwnerGate()
        let sound = tone(1, 0) + tone(3) + tone(1, 0)
        #expect(same(run(sound, likeness: { _ in nil }, gate: &gate).sound, sound))
    }

    @Test func oneBadJudgementDoesNotCutTheOwnerOffButTwoDo() {
        var once = VoiceOwnerGate()
        let sound = tone(1, 0) + tone(5) + tone(1, 0)
        #expect(same(run(sound, likeness: { $0 == 3 ? 0.1 : 0.6 }, gate: &once).sound, sound))
        var twice = VoiceOwnerGate()
        let cut = run(sound, likeness: { $0 >= 3 ? 0.1 : 0.6 }, gate: &twice)
        #expect(cut.decided == [.owner, .other])
        #expect(cut.sound.count == sound.count)
        #expect(!same(cut.sound, sound))
        #expect(same(Array(cut.sound.prefix(3 * 16_000)), Array(sound.prefix(3 * 16_000))))
    }

    @Test func ownerTakingOverFromSomeoneElseIsHeardFromTheirFirstWords() {
        var gate = VoiceOwnerGate()
        let sound = tone(1, 0) + tone(4) + tone(3, 0.2) + tone(1, 0)
        let course = run(sound, likeness: { $0 <= 7 ? 0.05 : 0.5 }, gate: &gate)
        #expect(course.decided == [.other, .owner])
        #expect(course.sound.count == sound.count)
        #expect(silent(Array(course.sound.prefix(16_000 * 3))))
        #expect(same(Array(course.sound[(16_000 * 5) ..< (16_000 * 8)]), Array(sound[(16_000 * 5) ..< (16_000 * 8)])))
    }

    @Test func soundIsHeldAtMostUntilTheFirstJudgement() {
        var gate = VoiceOwnerGate()
        let course = run(tone(1, 0) + tone(6), likeness: { _ in 0.6 }, gate: &gate)
        for (index, released) in course.releasedMs.enumerated() {
            let heard = (index + 1) * 777 / 16
            #expect(heard - released <= 1_100)
        }
    }

    @Test func steadyNoiseIsNotSomeoneSpeaking() {
        var gate = VoiceOwnerGate()
        let sound = tone(6, 0.02)
        let course = run(sound, likeness: { _ in 0 }, gate: &gate)
        #expect(course.sound.count == sound.count)
        #expect(same(course.sound, sound))
    }

    @Test func wordsAreUndecidedWhileTheVoiceIs() {
        var gate = VoiceOwnerGate()
        _ = gate.take(tone(1, 0) + tone(0.5))
        #expect(gate.speaker(fromMs: 1_000, toMs: 1_400) == .undecided)
        #expect(gate.speaker(fromMs: 0, toMs: 900) == .owner)
    }
}
