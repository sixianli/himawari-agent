import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import HimawariCore

@Suite struct VoiceScoreTests {
    @Test func keepsScoresInTheServersRange() {
        #expect(VoiceScore.clamp(1500) == 1000)
        #expect(VoiceScore.clamp(-3) == 0)
        #expect(VoiceScore.fromUnit(0.8234) == 823)
        #expect(VoiceScore.fromUnit(.nan) == 0)
        #expect(VoiceScore.loudness(dbfs: -30) == 700)
        #expect(VoiceScore.loudness(dbfs: -120) == 0)
        #expect(VoiceScore.loudness(dbfs: 3) == 1000)
    }
}

@Suite struct HeardUtteranceTests {
    private func heard(text: String = "我明天下午去牙医", speaker: HeardSpeaker? = HeardSpeaker(kind: .owner, score: 640)) -> HeardUtterance {
        HeardUtterance(utteranceId: "utt_AAAAAAAAAAAAAAAA", text: text, startedAt: Date(timeIntervalSince1970: 1_800_000_000.25), duration: 2.4, language: "zh-Hans-CN-extra-long-tag", confidence: 0.912, source: .deviceMicrophone, speaker: speaker)
    }

    @Test func buildsARecordTheServerAccepts() throws {
        let upload = SpeechUtteranceUpload(heard(), textLimit: nil)
        let json = try #require(try JSONSerialization.jsonObject(with: JSONEncoder().encode(upload)) as? [String: Any])
        #expect(Set(json.keys) == ["id", "type", "captureSource", "occurredAt", "confidence", "text", "speaker", "evidence"])
        #expect(json["id"] as? String == "perception:utt_AAAAAAAAAAAAAAAA")
        #expect(json["type"] as? String == "speech.utterance")
        #expect(json["captureSource"] as? String == "device_microphone")
        #expect(json["occurredAt"] as? String == "2027-01-15T08:00:00.250Z")
        #expect(json["confidence"] as? Int == 912)
        let evidence = try #require(json["evidence"] as? [String: Any])
        #expect(evidence["durationMs"] as? Int == 2400)
        #expect(evidence["language"] as? String == "zh-Hans-CN-extra")
        #expect(evidence["utteranceId"] as? String == "utt_AAAAAAAAAAAAAAAA")
        #expect(evidence["transcriber"] as? String == "device")
        let speaker = try #require(json["speaker"] as? [String: Any])
        #expect(speaker["kind"] as? String == "owner")
        #expect(speaker["score"] as? Int == 640)
    }

    @Test func cutsTextAtTheServersLimitAndLeavesOutAnUnknownSpeaker() throws {
        let upload = SpeechUtteranceUpload(heard(text: "一二三四五", speaker: nil), textLimit: 3)
        #expect(upload.text == "一二三")
        let json = try #require(try JSONSerialization.jsonObject(with: JSONEncoder().encode(upload)) as? [String: Any])
        #expect(json["speaker"] == nil)
    }
}

@Suite struct SentenceReaderTests {
    @Test func readsEachSentenceOnceAsTheAnswerGrows() {
        var reader = SentenceReader()
        #expect(reader.next(fullText: "好的，") == [])
        #expect(reader.next(fullText: "好的，我把会改到了下午三点。另外") == ["好的，我把会改到了下午三点。"])
        #expect(reader.next(fullText: "好的，我把会改到了下午三点。另外，记得带资料！") == ["另外，记得带资料！"])
        #expect(reader.finish(fullText: "好的，我把会改到了下午三点。另外，记得带资料！") == [])
    }

    @Test func keepsNumbersAndClosingQuotesTogether() {
        var reader = SentenceReader()
        #expect(reader.next(fullText: "It costs 3.5 dollars. Next") == ["It costs 3.5 dollars."])
        #expect(reader.next(fullText: "It costs 3.5 dollars. Next he said「好的。」然后") == ["Next he said「好的。」"])
        #expect(reader.finish(fullText: "It costs 3.5 dollars. Next he said「好的。」然后走了") == ["然后走了"])
    }

    @Test func startsOverWhenTheTextIsReplaced() {
        var reader = SentenceReader()
        _ = reader.next(fullText: "第一句。")
        #expect(reader.next(fullText: "换了。") == ["换了。"])
    }
}

@Suite struct VoiceprintTests {
    @Test func scoresTheOwnerHighAndSomeoneElseLow() throws {
        var enrollment = VoiceprintEnrollment(prompts: ["一", "二", "三"])
        #expect(enrollment.currentIndex == 0)
        enrollment.add([1, 0.1, 0])
        enrollment.add([0.9, 0, 0.1])
        #expect(enrollment.voiceprint(model: "m", at: Date()) == nil)
        enrollment.add([1, 0, 0])
        let print = try #require(enrollment.voiceprint(model: "m", at: Date(timeIntervalSince1970: 0)))
        #expect(print.samples == 3)
        #expect(try #require(print.score([1, 0.05, 0.05], model: "m")) > 990)
        #expect(try #require(print.score([0, 1, 0], model: "m")) < 100)
        #expect(print.score([0, -1, 0], model: "m") == 0)
    }

    @Test func refusesToCompareAcrossModelsOrSizes() throws {
        let print = try #require(Voiceprint(model: "m", samples: [[1, 0]], enrolledAt: Date()))
        #expect(print.score([1, 0], model: "other") == nil)
        #expect(print.score([1, 0, 0], model: "m") == nil)
        #expect(print.score([0, 0], model: "m") == nil)
        #expect(Voiceprint(model: "m", samples: [], enrolledAt: Date()) == nil)
        #expect(Voiceprint(model: "m", samples: [[1, 0], [1]], enrolledAt: Date()) == nil)
    }

    @Test func storesOnlyOnThisDeviceAndCanBeDeleted() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = FileVoiceprintStore(url: directory.appendingPathComponent("voiceprint.json"))
        #expect(try store.load() == nil)
        let print = try #require(Voiceprint(model: "m", samples: [[3, 4]], enrolledAt: Date(timeIntervalSince1970: 10)))
        try store.save(print)
        #expect(try store.load() == print)
        try store.delete()
        #expect(try store.load() == nil)
    }
}

@Suite struct ListeningSessionTests {
    private let t0 = Date(timeIntervalSince1970: 1_000)

    @Test func startsWithAMediumTapAndCountsTimeFromTheStart() {
        var session = ListeningSession()
        let started = session.handle(.ownerStarted(at: t0))
        #expect(started.haptic == .listeningStarted)
        #expect(started.microphoneOn)
        #expect(session.elapsed(at: t0.addingTimeInterval(2712)) == 2712)
        let stopped = session.handle(.ownerStopped(at: t0.addingTimeInterval(10)))
        #expect(stopped.haptic == .listeningStopped)
        #expect(!stopped.microphoneOn)
        #expect(session.elapsed(at: t0) == nil)
    }

    @Test func resumesQuietlyAfterACallWhenTheSystemSaysSo() {
        var session = ListeningSession()
        session.handle(.ownerStarted(at: t0))
        #expect(!session.handle(.interruptionBegan(at: t0.addingTimeInterval(60))).microphoneOn)
        #expect(session.elapsed(at: t0.addingTimeInterval(120)) == 120)
        let resumed = session.handle(.interruptionEnded(at: t0.addingTimeInterval(300), systemSuggestsResume: true))
        #expect(resumed.microphoneOn)
        #expect(resumed.notice == nil)
        #expect(session.elapsed(at: t0.addingTimeInterval(400)) == 400)
    }

    @Test func asksTheOwnerToTapWhenItCannotResumeByItself() {
        var session = ListeningSession()
        session.handle(.ownerStarted(at: t0))
        session.handle(.interruptionBegan(at: t0))
        #expect(session.handle(.interruptionEnded(at: t0, systemSuggestsResume: false)).notice == .pausedTapToContinue)
        var other = ListeningSession()
        other.handle(.ownerStarted(at: t0))
        other.handle(.interruptionBegan(at: t0))
        #expect(other.handle(.resumeFailed(at: t0)).notice == .pausedTapToContinue)
        #expect(other.handle(.ownerStarted(at: t0.addingTimeInterval(5))).microphoneOn)
    }

    @Test func stopsAtTheDailyLimitAndSaysWhenItComesBack() {
        var session = ListeningSession()
        session.handle(.ownerStarted(at: t0))
        let tomorrow = t0.addingTimeInterval(86_400)
        let stopped = session.handle(.audioLimitReached(at: t0, resumesAt: tomorrow))
        #expect(stopped.notice == .stopped(.dailyAudioLimit, resumesAt: tomorrow))
        #expect(!stopped.microphoneOn)
    }

    @Test func listensOnlyForItsNameWhenTheBatteryIsLowOrTheDeviceIsHot() {
        var session = ListeningSession(policy: ListeningPolicy(batteryFloorPercent: 20))
        session.handle(.ownerStarted(at: t0))
        #expect(session.handle(.power(batteryPercent: 50, charging: false, hot: false)).notice == nil)
        let low = session.handle(.power(batteryPercent: 19, charging: false, hot: false))
        #expect(low.notice == .downgraded(.batteryLow))
        #expect(low.state == .listening(since: t0, mode: .nameOnly, downgrade: .batteryLow))
        #expect(session.handle(.power(batteryPercent: 19, charging: true, hot: false)).notice == .restored)
        #expect(session.handle(.power(batteryPercent: 90, charging: true, hot: true)).notice == .downgraded(.deviceHot))
        #expect(session.handle(.power(batteryPercent: 90, charging: true, hot: true)).notice == nil)
    }

    @Test func ignoresEventsThatDoNotApply() {
        var session = ListeningSession()
        #expect(session.handle(.interruptionBegan(at: t0)).state == .off)
        #expect(session.handle(.power(batteryPercent: 5, charging: false, hot: true)).notice == nil)
    }
}

@Suite struct SpeechEndDetectorTests {
    private func run(_ levels: [Double], step: TimeInterval = 0.1) -> [SpeechEndDetector.Segment] {
        var detector = SpeechEndDetector()
        return levels.compactMap { detector.feed(level: $0, duration: step) }
    }

    @Test func endsTheSentenceShortlyAfterTheVoiceStops() throws {
        let quiet = [Double](repeating: -58, count: 10)
        let speech = [Double](repeating: -25, count: 30)
        let segments = run(quiet + speech + quiet)
        let segment = try #require(segments.first)
        #expect(segments.count == 1)
        #expect(abs(segment.start - 0.8) < 0.15)
        #expect(abs(segment.end - 4.1) < 0.15)
    }

    @Test func doesNotCutASentenceAtAShortBreath() {
        let quiet = [Double](repeating: -58, count: 10)
        let speech = [Double](repeating: -25, count: 15)
        let breath = [Double](repeating: -58, count: 4)
        let segments = run(quiet + speech + breath + speech + quiet)
        #expect(segments.count == 1)
    }

    @Test func ignoresASilentRoomAndAShortClick() {
        let quiet = [Double](repeating: -58, count: 40)
        #expect(run(quiet).isEmpty)
        #expect(run(quiet + [-20] + quiet).isEmpty)
    }

    @Test func aSentenceThatNeverPausesIsStillCutAtTheLimit() throws {
        let segments = run([Double](repeating: -25, count: 150))
        let segment = try #require(segments.first)
        #expect(abs(segment.duration - SpeechEndDetector.longestSegment) < 0.2)
    }
}
