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
    private var replies = 0

    func begin(reply: Int) { lock.withLock { bytes = 0; replies += 1 } }
    func play(_ sound: Data) { lock.withLock { bytes += sound.count } }
    func pause() {}
    func resume() {}
    func stop() -> Int { lock.withLock { bytes / 96 } }
    func finishPlaying(reply: Int) async {}
    var played: Int { lock.withLock { bytes } }
    var begun: Int { lock.withLock { replies } }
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

    init(said: [VoiceHeard]) {
        unsaid = said
        (captured, capture) = AsyncStream.makeStream(of: VoiceCaptured.self)
    }

    var speaker: VoiceCallSpeaker { sound }
    let voice = StagedVoice()
    var speech: VoiceSpeech { voice }

    func mayListen() async -> Bool { true }

    func open() async throws {
        let microphone = Task { [capture] in
            while !Task.isCancelled {
                capture.yield(.sound(Data(count: 80 * VoiceCallLine.micBytesPerMs)))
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

    @Test func aCallWithOnlyThePhonesVoice() async throws {
        let control = Control(base: try #require(controlURL.flatMap(URL.init(string:))))
        let paired = try await pair(control)
        let api = paired.api
        let gear = RecordedGear(said: [])
        let conversation = VoiceConversation(
            connect: { try await api.voiceCall(threadId: $0, callId: $1) },
            usage: { try await api.voiceUsage() },
            gear: { gear }
        )
        conversation.start(in: paired.threadId)
        try await until("the reason there is no better voice") { conversation.voiceNote == .phone }
        gear.say(try #require(paired.said.first))
        try await until("the reply in the phone's voice") { gear.voice.sentences == ["在呢。", "你说。"] }
        try await until("the reply on the screen") { conversation.captions.lines.contains { $0.role != .owner && $0.text == "在呢。你说。" } }
        try await until("the reply to be over") { !conversation.speaking }
        #expect(gear.sound.played == 2 * 96 * 200)
        #expect(conversation.status(working: false, ownerAwaited: false) == .listening)
        conversation.hangUp()
    }

    @Test func aWholeCall() async throws {
        let control = Control(base: try #require(controlURL.flatMap(URL.init(string:))))
        let paired = try await pair(control)
        let (api, threadId, said) = (paired.api, paired.threadId, paired.said)
        let words = try #require(said.first?.text)
        let gear = RecordedGear(said: said)
        var shown: Set<String> = []
        let conversation = VoiceConversation(
            connect: { try await api.voiceCall(threadId: $0, callId: $1) },
            usage: { try await api.voiceUsage() },
            gear: { gear },
            lingerSeconds: 0.1
        )
        conversation.isShown = { shown.contains($0) }

        conversation.start(in: threadId)
        #expect(conversation.status(working: false, ownerAwaited: false) == .opening)
        try await until("the call to be live") { conversation.connection == .live }
        try await until("the owner's words on the screen") { conversation.captions.lines.contains { $0.role == .owner && $0.text == words } }
        try await until("the front's voice") { gear.sound.played > 0 }
        try await until("the words in the conversation") { conversation.captions.lines.contains { $0.role == .owner && $0.becomes != nil } }
        let kept = try #require(conversation.captions.lines.first { $0.role == .owner }?.becomes)
        #expect(try await messages(control) == [Message(id: kept, role: "owner", text: words)])
        shown = [kept]
        conversation.messagesChanged()
        #expect(!conversation.captions.lines.contains { $0.role == .owner })

        _ = try await control.call("drop", [:])
        try await until("the lost connection to be noticed") { conversation.connection == .reconnecting }
        #expect(conversation.status(working: false, ownerAwaited: false) == .reconnecting)
        try await until("the call to come back") { conversation.connection == .live }

        let answer = "提醒设好了，后天早上八点半叫你。"
        let before = gear.sound.begun
        _ = try await control.call("answer", ["text": answer])
        try await until("the answer to be read aloud") { gear.sound.begun == before + 1 && !conversation.speaking }
        #expect(!conversation.captions.lines.contains { $0.text.contains(answer) })
        #expect(try await api.voiceUsage().usedUp == false)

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
