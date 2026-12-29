@testable import HimawariCore
import Testing

@Suite struct MicrophoneWatchTests {
    private let silence = [Float](repeating: 0, count: 960)

    @Test func aMicrophoneThatHandsOverOnlyZerosOrNothingAtAllIsFoundOutInThreeSeconds() {
        for heard in [silence, []] {
            var watch = MicrophoneWatch()
            var findings: [MicrophoneWatch.Finding] = []
            for _ in 0 ..< 300 {
                if let finding = watch.read(heard, passedMs: 20, muted: false) { findings.append(finding) }
            }
            #expect(findings == [.silent])
            var early = MicrophoneWatch()
            #expect((0 ..< 149).allSatisfy { _ in early.read(heard, passedMs: 20, muted: false) == nil })
        }
    }

    @Test func aQuietRoomIsNotADeadMicrophone() {
        var watch = MicrophoneWatch()
        #expect(watch.read(silence, passedMs: 20, muted: false) == nil)
        #expect(watch.read([0, 0.00002, 0], passedMs: 20, muted: false) == .hears)
        #expect((0 ..< 500).allSatisfy { _ in watch.read(silence, passedMs: 20, muted: false) == nil })
    }

    @Test func aMutedMicrophoneIsNotBlamed() {
        var watch = MicrophoneWatch()
        #expect((0 ..< 500).allSatisfy { _ in watch.read(silence, passedMs: 20, muted: true) == nil })
        #expect(watch.read([0.1], passedMs: 20, muted: false) == .hears)
    }

    @Test func whatThePhoneReportsAboutItselfNeverCarriesWords() {
        let condition = VoiceGearCondition(microphone: "processed-48000-1-heard-0", words: "failed-听写 SFSpeechErrorDomain 5")
        #expect(condition.microphone == "processed-48000-1-heard-0")
        #expect(condition.words == "failed----SFSpeechErrorDomain-5")
        #expect(VoiceGearCondition.plain("听写") == "unknown")
        #expect(VoiceGearCondition.plain(String(repeating: "a", count: 300)).count == VoiceGearCondition.longest)
    }
}
