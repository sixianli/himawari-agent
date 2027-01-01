#if DEBUG
import Foundation
import Testing
@testable import HimawariCore

@Suite struct StagedSensesTests {
    @Test func onlyALaunchThatNamesAFolderStagesAnything() {
        #expect(StagedSenses.launched([:]) == nil)
        #expect(StagedSenses.launched([StagedSenses.folderKey: ""]) == nil)
        #expect(StagedSenses.launched([StagedSenses.folderKey: "/tmp/stage"])?.camera.path == "/tmp/stage/camera")
    }

    @Test func aFilmPlaysItsFramesInOrderAndAMissingOneHasNone() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let senses = StagedSenses(folder: folder)
        #expect(StagedSenses.frames(in: senses.camera) == [])
        try FileManager.default.createDirectory(at: senses.camera, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        for name in ["02.jpg", "10.jpg", "01.jpg"] { try Data([1]).write(to: senses.camera.appendingPathComponent(name)) }
        #expect(StagedSenses.frames(in: senses.camera).map(\.lastPathComponent) == ["01.jpg", "02.jpg", "10.jpg"])
    }

    @Test func wordsPutInTheFolderAreTakenOnce() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let senses = StagedSenses(folder: folder)
        #expect(senses.takeWords() == nil)
        try VoicePCM.data([0.25, -0.5]).write(to: folder.appendingPathComponent("said.pcm"))
        #expect(senses.takeWords() == [0.25, -0.5])
        #expect(senses.takeWords() == nil)
    }

    @Test func theMicrophoneHearsWordsAsFastAsTheyAreSpokenAndSilenceAround() {
        var microphone = StagedMicrophone(rate: 10)
        #expect(microphone.pass(seconds: 0.25) == [0, 0])
        microphone.say([1, 2, 3, 4])
        #expect(microphone.pass(seconds: 0.25) == [1, 2, 3])
        #expect(microphone.pass(seconds: 0.25) == [4, 0])
    }

    @Test func theSpeakerPlaysByTheClockAndSaysHowMuchWasHeardWhenStopped() {
        var speaker = StagedSpeaker()
        speaker.begin(reply: 1)
        let second = VoicePCM.data([Float](repeating: 0.1, count: VoicePCM.speakerRate))
        speaker.play(second)
        speaker.play(second)
        speaker.pass(seconds: 1.1)
        #expect(speaker.isPlaying(reply: 1))
        speaker.paused = true
        speaker.pass(seconds: 5)
        #expect(speaker.isPlaying(reply: 1))
        #expect(speaker.stop() == 1000)
        #expect(!speaker.isPlaying)
    }
}
#endif
