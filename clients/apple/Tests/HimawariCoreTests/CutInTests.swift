import Foundation
@testable import HimawariCore
import HimawariEar
import Testing

struct CutInTests {
    private static let repository = (0 ..< 5).reduce(URL(fileURLWithPath: #filePath)) { url, _ in url.deletingLastPathComponent() }
    private static let fixtures = repository.appending(path: "test/fixtures")
    private static let wavHeader = 44
    private static let tick = 320
    private static let tapEvery = 1_600

    private struct Told {
        var spokenAt: [Double] = []
        var sound: [Float] = []
        var ear: EarWhileSpeaking
    }

    private static func sound(_ name: String) throws -> [Float] {
        try VoicePCM.samples(Data(contentsOf: fixtures.appending(path: "\(name).wav")).dropFirst(wavHeader))
    }

    private static func listen(microphone: [Float], played: [Float], tells: Bool = true, speaking: (Double) -> Bool = { _ in true }) throws -> Told {
        var told = try Told(ear: EarWhileSpeaking())
        for from in stride(from: 0, to: microphone.count - tick + 1, by: tick) {
            let at = Double(from) / Double(VoicePCM.microphoneRate)
            if tells, from > 0, from % tapEvery == 0 {
                told.ear.played(Array(played[from - tapEvery ..< from]), at: 50 + at - Double(tapEvery) / Double(VoicePCM.microphoneRate))
            }
            take(told.ear.heard(Array(microphone[from ..< from + tick]), at: 50 + at, speaking: speaking(at)), at: at, into: &told)
        }
        take(told.ear.finish(), at: .infinity, into: &told)
        return told
    }

    private static func take(_ steps: [EarWhileSpeaking.Step], at time: Double, into told: inout Told) {
        for step in steps {
            switch step {
            case let .sound(samples): told.sound += samples
            case .someoneSpeaks: told.spokenAt.append(time)
            }
        }
    }

    @Test func whatIsLeftIsWhatThePublishedModelLeaves() throws {
        let microphone = try Self.sound("cut-in/she-talks-then-he-does-microphone")
        let played = try Self.sound("cut-in/she-talks-then-he-does-played")
        let published = try Self.sound("cut-in/without-her")
        var remover = try EchoRemover()
        var left: [Float] = []
        for from in stride(from: 0, to: 5 * VoicePCM.microphoneRate, by: EchoRemover.hop) {
            left += remover.take(heard: Array(microphone[from ..< from + EchoRemover.hop]), played: Array(played[from ..< from + EchoRemover.hop]))
        }
        let differences = zip(left.dropFirst(4 * VoicePCM.microphoneRate), published).map { $0 - $1 }
        #expect(VoicePCM.decibels(differences) < VoicePCM.decibels(published) - 30)
    }

    @Test func weightsThatAreCutOffAreRefused() throws {
        let weights = try Data(contentsOf: #require(EchoRemover.weights))
        #expect(throws: EchoRemover.Problem.weightsDoNotFit) { try EchoRemover(weights: weights.dropLast(2)) }
        #expect(throws: EchoRemover.Problem.weightsDoNotFit) { try EchoRemover(weights: weights + Data([0, 0])) }
    }

    @Test func someoneWhoSpeaksWhileSheTalksIsHeardWithinASecondAndNotBefore() throws {
        let microphone = try Self.sound("cut-in/she-talks-then-he-does-microphone")
        let told = try Self.listen(microphone: microphone, played: Self.sound("cut-in/she-talks-then-he-does-played"))
        let first = try #require(told.spokenAt.first)
        #expect(told.spokenAt.count == 1)
        #expect(first > 4 && first < 5)
        #expect(told.sound.prefix(3 * VoicePCM.microphoneRate).allSatisfy { $0 == 0 })
        #expect(VoicePCM.decibels(Array(told.sound.suffix(VoicePCM.microphoneRate))) > -40)
        #expect(told.sound.count == microphone.count / Self.tick * Self.tick)
        #expect(told.ear.hears)
        #expect(told.ear.report.voices == 1)
    }

    @Test func herOwnVoiceFromTheLoudspeakerNeitherStopsHerNorReachesTheDictation() throws {
        let told = try Self.listen(microphone: Self.sound("cut-in/only-she-talks-microphone"), played: Self.sound("cut-in/only-she-talks-played"))
        #expect(told.spokenAt == [])
        #expect(told.sound.prefix(5 * VoicePCM.microphoneRate).allSatisfy { $0 == 0 })
    }

    @Test func withoutKnowingWhatIsPlayingNothingCountsAsSomeoneSpeaking() throws {
        let told = try Self.listen(microphone: Self.sound("cut-in/only-she-talks-microphone"), played: [], tells: false)
        #expect(told.spokenAt == [])
        #expect(told.ear.report.unmatched == told.ear.report.blocks)
    }

    @Test func whileSheIsQuietEverySoundPassesUntouched() throws {
        let microphone = try Self.sound("cut-in/she-talks-then-he-does-microphone")
        let told = try Self.listen(microphone: microphone, played: [], tells: false, speaking: { _ in false })
        #expect(told.sound == Array(microphone.prefix(microphone.count / Self.tick * Self.tick)))
        #expect(told.ear.report.blocks == 0)
    }

    @Test func aMicrophoneThatGivesNothingWhileSheTalksMeansNobodyCanCutIn() throws {
        let played = try Self.sound("cut-in/only-she-talks-played")
        let told = try Self.listen(microphone: [Float](repeating: 0, count: played.count), played: played)
        #expect(!told.ear.hears)
        #expect(told.spokenAt == [])
        #expect(told.ear.report.told.hasPrefix("blocks-\(told.ear.report.blocks)-silent-100-"))
    }

    @Test func aVoiceThatWasNotMeantForHerMakesTheNextOneHarderToMistake() throws {
        let microphone = try Self.sound("cut-in/she-talks-then-he-does-microphone")
        let played = try Self.sound("cut-in/she-talks-then-he-does-played")
        var told = try Self.listen(microphone: microphone, played: played)
        told.ear.wasMistaken()
        #expect(told.ear.report.mistakes == 1)
        #expect(told.ear.report.told.hasSuffix("voices-1-mistakes-1"))
    }

    @Test func aRoomWithAnEchoLetsARealVoiceThrough() throws {
        let voice = try Self.sound("live-view-call/what-is-this-1")
        let hers = try Self.sound("speech/human-voice")
        var room = StagedRoom()
        let length = 5 * VoicePCM.microphoneRate
        let played = (0 ..< length).map { hers[$0 % hers.count] }
        let from = 3 * VoicePCM.microphoneRate
        let words = (0 ..< length).map { $0 >= from && $0 - from < voice.count ? voice[$0 - from] : 0 }
        let echo = StagedRoomEcho.only(playing: played)
        #expect(try Self.listen(microphone: echo, played: played).spokenAt == [])
        let told = try Self.listen(microphone: room.microphone(playing: played, words: words), played: played)
        let first = try #require(told.spokenAt.first)
        #expect(first > 3 && first < 4.5)
    }

    @Test func aClockThatIsReadAFewMillisecondsLateDoesNotTurnHerVoiceIntoSomeoneElses() throws {
        let hers = try Self.sound("cut-in/only-she-talks-played")
        let echo = StagedRoomEcho.only(playing: hers)
        func left(late: [Double]) throws -> Double {
            var ear = try EarWhileSpeaking()
            for (turn, from) in stride(from: 0, to: 4 * VoicePCM.microphoneRate, by: Self.tick).enumerated() {
                let at = 50 + Double(from) / Double(VoicePCM.microphoneRate) + late[turn % late.count]
                ear.played(Array(hers[from ..< from + Self.tick]), at: at)
                _ = ear.heard(Array(echo[from ..< from + Self.tick]), at: at, speaking: true)
            }
            #expect(ear.report.voices == 0)
            return ear.report.leftDecibels
        }
        #expect(try left(late: [0, 0.008, 0.001, 0.006, 0.003]) < left(late: [0]) + 3)
    }

    @Test func playedSoundIsFoundByTheMomentItWasPlayed() {
        var played = PlayedSound(rate: 100)
        played.add([1, 2, 3, 4, 5], at: 10)
        played.add([6, 7, 8], at: 10.0502)
        #expect(played.sound(from: 10.03, count: 4) == [4, 5, 6, 7])
        #expect(played.sound(from: 10.05, count: 4) == nil)
        #expect(played.sound(from: 9.99, count: 2) == nil)
        played.add([9], at: 10.11)
        #expect(played.sound(from: 10.07, count: 5) == [8, 0, 0, 0, 9])
        played.add([5], at: 90)
        #expect(played.sound(from: 90, count: 1) == [5])
        #expect(played.sound(from: 10, count: 1) == nil)
    }
}

private enum StagedRoomEcho {
    static func only(playing: [Float]) -> [Float] {
        var room = StagedRoom()
        return room.microphone(playing: playing, words: [Float](repeating: 0, count: playing.count))
    }
}
