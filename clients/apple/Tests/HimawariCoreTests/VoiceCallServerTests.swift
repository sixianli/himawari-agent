import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import HimawariCore

private let controlURL = ProcessInfo.processInfo.environment["HIMAWARI_VOICE_CONTROL"]

private struct NeverHappened: Error, CustomStringConvertible {
    let description: String
}

private final class CountedSound: VoiceCallSpeaker, @unchecked Sendable {
    private let lock = NSLock()
    private var bytes = 0

    func begin(reply: Int) { lock.withLock { bytes = 0 } }
    func play(_ sound: Data) { lock.withLock { bytes += sound.count } }
    func pause() {}
    func resume() {}
    func stop() -> Int { lock.withLock { bytes / 96 } }
    func finishPlaying(reply: Int) async {}
}

private final class StagedVoice: VoiceSpeech, @unchecked Sendable {
    private let lock = NSLock()
    private var said: [String] = []

    var sentences: [String] { lock.withLock { said } }

    func sound(saying sentence: String) -> AsyncStream<Data> {
        lock.withLock { said.append(sentence) }
        return AsyncStream { sounds in
            sounds.yield(Data(count: 96 * 200))
            sounds.finish()
        }
    }
}

private final class RecordedGear: VoiceCallGear, @unchecked Sendable {
    let captured: AsyncStream<VoiceCaptured>
    let news = AsyncStream<VoiceGearNews> { _ in }
    let sound = CountedSound()
    private let capture: AsyncStream<VoiceCaptured>.Continuation
    private let lock = NSLock()
    private var unsaid: [VoiceHeard]
    private var microphone: Task<Void, Never>?
    private var rings = 0

    init(said: [VoiceHeard]) {
        unsaid = said
        (captured, capture) = AsyncStream.makeStream(of: VoiceCaptured.self)
    }

    var speaker: VoiceCallSpeaker { sound }
    let voice = StagedVoice()
    var speech: VoiceSpeech { voice }

    func mayListen() async -> Bool { true }

    func open() async throws {
        let said = lock.withLock { unsaid }
        let microphone = Task { [capture] in
            var capturedMs = 0
            while !Task.isCancelled {
                capture.yield(.sound(Data(count: 80 * VoiceCallLine.micBytesPerMs)))
                for piece in said where capturedMs ..< capturedMs + 80 ~= piece.toMs {
                    capture.yield(.heard(VoiceHeard(fromMs: piece.fromMs, toMs: piece.toMs, text: piece.text, isFinal: false)))
                }
                capturedMs += 80
                try? await Task.sleep(for: .milliseconds(80))
            }
        }
        lock.withLock { self.microphone = microphone }
    }

    func settle(throughMs: Int) {
        let settled = lock.withLock {
            let settled = unsaid.filter { $0.middleMs <= throughMs }
            unsaid.removeAll { $0.middleMs <= throughMs }
            return settled
        }
        for piece in settled { capture.yield(.heard(piece)) }
        capture.yield(.settled(throughMs: throughMs))
    }

    func say(_ piece: VoiceHeard) { capture.yield(.heard(piece)) }
    func mute(_ muted: Bool) {}
    func levels() -> [Double] { [] }

    func finishWords() async {}

    func ring(_ sound: Data) async { lock.withLock { rings += 1 } }
    var rang: Int { lock.withLock { rings } }

    func close() async {
        lock.withLock { microphone }?.cancel()
        capture.finish()
    }
}

@MainActor
private func until(_ what: String, _ look: @MainActor () async throws -> Bool) async throws {
    let deadline = Date().addingTimeInterval(20)
    while try await !look() {
        if Date() > deadline { throw NeverHappened(description: what) }
        try await Task.sleep(for: .milliseconds(20))
    }
}

@Suite(.serialized, .enabled(if: controlURL != nil))
@MainActor
struct VoiceCallServerTests {
    private struct Message: Equatable {
        let id: String
        let role: String
        let text: String
    }

    private func messages(_ control: Control) async throws -> [Message] {
        let found = try await control.call("messages")["messages"] as? [[String: Any]] ?? []
        return found.compactMap { row in
            guard let id = row["id"] as? String, let role = row["role"] as? String, let text = row["text"] as? String else { return nil }
            return Message(id: id, role: role, text: text)
        }
    }

    private struct Paired {
        let api: DeviceAPI
        let threadId: String
        let said: [VoiceHeard]
    }

    private func pair(_ control: Control) async throws -> Paired {
        let deviceKey = try SoftwareKeySigner()
        let paired = try await control.call("pair", [
            "devicePublicKey": try deviceKey.publicKeySPKI().base64EncodedString(),
            "confirmPublicKey": try SoftwareKeySigner().publicKeySPKI().base64EncodedString(),
        ])
        let clock = ServerClock()
        clock.set(try #require(paired["now"] as? String))
        let http = DeviceHTTPClient(now: { clock.now })
        let origin = try #require((paired["origin"] as? String).flatMap(URL.init(string:)))
        http.use(DeviceCredentials(origin: origin, deviceId: try #require(paired["deviceId"] as? String), deviceKey: deviceKey))
        let api = DeviceAPI(http: http)
        let threadId = try #require(paired["threadId"] as? String)
        let said = (paired["said"] as? [[String: Any]] ?? []).map { row in
            VoiceHeard(fromMs: row["from"] as? Int ?? 0, toMs: row["to"] as? Int ?? 0, text: row["text"] as? String ?? "", isFinal: true)
        }
        return Paired(api: api, threadId: threadId, said: said)
    }

    private func dial(_ paired: Paired, gear: RecordedGear) -> VoiceConversation {
        let api = paired.api
        let conversation = VoiceConversation(
            connect: { try await api.voiceCall(threadId: $0, callId: $1) },
            gear: { gear },
            lingerSeconds: 0.1
        )
        conversation.start(in: paired.threadId)
        return conversation
    }

    @Test func aCallHimawariEnds() async throws {
        let control = Control(base: try #require(controlURL.flatMap(URL.init(string:))))
        let paired = try await pair(control)
        let gear = RecordedGear(said: paired.said)
        let conversation = dial(paired, gear: gear)
        try await until("the words in the conversation") { try await messages(control).last?.text == paired.said.first?.text }
        try await until("Himawari to be thinking") { conversation.status == .thinking }
        _ = try await control.call("hang-up", [:])
        try await until("the call to be over") { !conversation.active }
        try await until("the sound of hanging up") { gear.rang == 1 }
        #expect(conversation.notice == nil)
        #expect(gear.voice.sentences.isEmpty)
        #expect(!conversation.captions.lines.contains { $0.role != .owner })
    }

    @Test func aWholeCall() async throws {
        let control = Control(base: try #require(controlURL.flatMap(URL.init(string:))))
        let paired = try await pair(control)
        let words = try #require(paired.said.first?.text)
        let gear = RecordedGear(said: paired.said)
        var shown: Set<String> = []
        let conversation = dial(paired, gear: gear)
        conversation.isShown = { shown.contains($0) }

        #expect(conversation.status == .opening)
        try await until("the call to be live") { conversation.connection == .live }
        try await until("the owner's words on the screen") { conversation.captions.lines.contains { $0.role == .owner && $0.text == words } }
        try await until("the words in the conversation") { conversation.captions.lines.contains { $0.role == .owner && $0.becomes != nil } }
        let kept = try #require(conversation.captions.lines.first { $0.role == .owner }?.becomes)
        #expect(try await messages(control) == [Message(id: kept, role: "owner", text: words)])
        shown = [kept]
        conversation.messagesChanged()
        #expect(!conversation.captions.lines.contains { $0.role == .owner })
        try await until("Himawari to be thinking") { conversation.status == .thinking }

        _ = try await control.call("drop", [:])
        try await until("the lost connection to be noticed") { conversation.status == .reconnecting }
        try await until("the call to come back") { conversation.status == .thinking }

        _ = try await control.call("answer", ["text": "明天十点开会。在三楼。"])
        try await until("the answer to be read aloud") { gear.voice.sentences == ["明天十点开会。", "在三楼。"] }
        try await until("the answer to be over") { conversation.status == .listening }
        #expect(!conversation.captions.lines.contains { $0.role != .owner })

        let last = VoiceHeard(fromMs: 600_000, toMs: 601_000, text: "明早七点叫我", isFinal: false)
        gear.say(last)
        try await until("the last words on the screen") { conversation.captions.lines.contains { $0.text == last.text } }
        conversation.hangUp()
        #expect(!conversation.active)
        #expect(conversation.notice == nil)
        try await until("the last words in the conversation") { try await messages(control).last?.text == last.text }
        try await until("the captions to leave") { conversation.captions.isEmpty }
    }
}
