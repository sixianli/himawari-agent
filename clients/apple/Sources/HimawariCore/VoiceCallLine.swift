import Foundation

public protocol VoiceCallSpeaker: AnyObject, Sendable {
    func begin(reply: Int)
    func play(_ sound: Data)
    func pause()
    func resume()
    func stop() -> Int
    func finishPlaying(reply: Int) async
}

public protocol VoiceSpeech: AnyObject, Sendable {
    func sound(saying sentence: String) -> AsyncStream<Data>
}

public enum VoiceCaptured: Sendable, Equatable {
    case sound(Data)
    case heard(VoiceHeard)
    case settled(throughMs: Int)
    case condition(VoiceGearCondition)
    case called(VoiceHeardBy)
    case holdOn
    case goOn
    case ignored(VoiceIgnored)
}

public enum VoiceCallUpdate: Sendable, Equatable {
    case connecting
    case sees(callId: String?)
    case stopShowing
    case live(VoiceCallNow)
    case reconnecting
    case heard(VoiceHeard)
    case ignored(VoiceIgnored)
    case speaking(reply: Int, readsMessageId: String?, atMs: Int)
    case saying(reply: Int, text: String)
    case stopped(reply: Int)
    case kept(VoiceKept)
    case ended(VoiceCallEnd)
}

public struct VoiceCallPatience: Sendable, Equatable {
    public var giveUpSeconds: TimeInterval
    public var longestPauseSeconds: TimeInterval
    public var backlogMs: Int
    public var goodbyeSeconds: TimeInterval
    public var microphoneSeconds: TimeInterval
    public var answerSeconds: TimeInterval
    public var holdSeconds: TimeInterval
    public var stopSeconds: TimeInterval
    public var longestHoldSeconds: TimeInterval

    public init(giveUpSeconds: TimeInterval = 120, longestPauseSeconds: TimeInterval = 4, backlogMs: Int = 4_000, goodbyeSeconds: TimeInterval = 8, microphoneSeconds: TimeInterval = 10, answerSeconds: TimeInterval = 5, holdSeconds: TimeInterval = 2, stopSeconds: TimeInterval = 1, longestHoldSeconds: TimeInterval = 10) {
        self.giveUpSeconds = giveUpSeconds
        self.longestPauseSeconds = longestPauseSeconds
        self.backlogMs = backlogMs
        self.goodbyeSeconds = goodbyeSeconds
        self.microphoneSeconds = microphoneSeconds
        self.answerSeconds = answerSeconds
        self.holdSeconds = holdSeconds
        self.stopSeconds = stopSeconds
        self.longestHoldSeconds = longestHoldSeconds
    }
}

public actor VoiceCallLine {
    public static let micBytesPerMs = 32
    private static let troubleWaitSeconds: TimeInterval = 0.5
    private static let troubleWaits = 10
    private static let keepsUnconnectedMs = 30_000
    public typealias Connect = @Sendable (_ callId: String) async throws -> VoiceCallChannel

    public nonisolated let updates: AsyncStream<VoiceCallUpdate>

    private enum Outgoing {
        case frame(VoiceCallFrame)
        case sound(Data)
        case earlierSound(Data)
    }

    private struct Heard {
        let piece: VoiceHeard
        var sent: Bool
    }

    private struct Reading {
        let reply: Int
        let shown: Bool
        let sentences: AsyncStream<String>.Continuation
        let speaking: Task<Void, Never>
        var reader = SentenceReader()
        var text = ""
    }

    private enum Watch {
        case over
        case redial
        case lost(wasConnected: Bool, refused: Bool)
    }

    private let connect: Connect
    private let speaker: VoiceCallSpeaker
    private let speech: VoiceSpeech
    private let settle: @Sendable (_ throughMs: Int) -> Void
    private let patience: VoiceCallPatience
    private let now: @Sendable () -> Date
    private let pause: @Sendable (TimeInterval) async -> Void
    private let publish: AsyncStream<VoiceCallUpdate>.Continuation
    private var callId = VoiceCallLine.newCallId()
    private var channel: VoiceCallChannel?
    private var outbox: [Outgoing] = []
    private var queuedSoundBytes = 0
    private var unconnected: [Data] = []
    private var pumping = false
    private var micMs = 0
    private var unkept: [Heard] = []
    private var heardByServer: [VoiceHeard] = []
    private var condition: VoiceGearCondition?
    private var heardBy: VoiceHeardBy?
    private var reading: Reading?
    private var held: Task<Void, Never>?
    private var heldSince = Date.distantPast
    private var voices = VoiceOwnerGate()
    private var claims = 0
    private var redials = false
    private var over = false

    public init(
        connect: @escaping Connect,
        speaker: VoiceCallSpeaker,
        speech: VoiceSpeech,
        settle: @escaping @Sendable (_ throughMs: Int) -> Void,
        patience: VoiceCallPatience = VoiceCallPatience(),
        now: @escaping @Sendable () -> Date = { Date() },
        pause: @escaping @Sendable (TimeInterval) async -> Void = { seconds in try? await Task.sleep(for: .seconds(seconds)) }
    ) {
        self.connect = connect
        self.speaker = speaker
        self.speech = speech
        self.settle = settle
        self.patience = patience
        self.now = now
        self.pause = pause
        (updates, publish) = AsyncStream.makeStream(of: VoiceCallUpdate.self)
    }

    var waitingSoundMs: Int { queuedSoundBytes / Self.micBytesPerMs }

    public static func newCallId() -> String {
        UUID().uuidString.lowercased()
    }

    public func run() async {
        var failures = 0
        var lostSince = now()
        while !over, !Task.isCancelled {
            switch await talk() {
            case .over:
                break
            case .redial:
                failures = 0
                lostSince = now()
                publish.yield(.reconnecting)
            case let .lost(wasConnected, refused):
                if refused {
                    finish(.failed)
                    break
                }
                if wasConnected {
                    failures = 0
                    lostSince = now()
                }
                if now().timeIntervalSince(lostSince) >= patience.giveUpSeconds {
                    finish(.failed)
                    break
                }
                guard !over else { break }
                publish.yield(.reconnecting)
                await pause(min(patience.longestPauseSeconds, DeviceEventStream.backoff(failures: failures)))
                failures += 1
            }
        }
        finish(.owner)
    }

    public func take(_ captured: VoiceCaptured) {
        guard !over else { return }
        switch captured {
        case let .sound(sound):
            sendSound(sound)
            holdWhileSomeoneSpeaks(sound)
        case let .heard(piece):
            if !heardByServer.contains(where: { $0.fromMs < piece.middleMs && piece.middleMs < $0.toMs }) { publish.yield(.heard(piece)) }
            if piece.isFinal, !piece.text.isEmpty { unkept.append(Heard(piece: piece, sent: false)) }
            send(.heard(piece))
            if held != nil, !piece.text.isEmpty { hold(patience.stopSeconds) }
        case let .settled(throughMs):
            send(.settled(throughMs: throughMs))
        case let .condition(condition):
            self.condition = condition
            send(.condition(told(condition)))
        case let .called(heard):
            called(heard)
        case .holdOn:
            guard reading != nil, held == nil else { return }
            speaker.pause()
            heldSince = now()
            hold(patience.holdSeconds)
        case .goOn:
            goOn()
        case let .ignored(words):
            publish.yield(.ignored(words))
        }
    }

    private func called(_ heard: VoiceHeardBy) {
        guard heard != heardBy else { return }
        let tookEarsOff = heardBy == .ears
        heardBy = heard
        send(.called(heard))
        guard tookEarsOff, let reply = reading?.reply else { return }
        stopReading()
        letGo()
        send(.played(reply: reply, playedMs: speaker.stop()))
    }

    public func showing(_ state: PictureViewState) {
        guard !over else { return }
        send(.view(state))
    }

    public func claimed() {
        claims += 1
        if let condition { send(.condition(told(condition))) }
    }

    private func told(_ condition: VoiceGearCondition) -> VoiceGearCondition {
        guard claims > 0 else { return condition }
        return VoiceGearCondition(microphone: condition.microphone, words: "\(condition.words)-claimed-\(claims)")
    }

    private func holdWhileSomeoneSpeaks(_ sound: Data) {
        for case let .ask(question) in voices.take(VoicePCM.samples(sound)) { _ = voices.judged(question.id, likeness: nil) }
        guard held != nil, voices.hearsSomeone, now().timeIntervalSince(heldSince) < patience.longestHoldSeconds else { return }
        hold(patience.holdSeconds)
    }

    private func hold(_ seconds: TimeInterval) {
        held?.cancel()
        held = Task { [pause] in
            await pause(seconds)
            guard !Task.isCancelled else { return }
            goOn()
        }
    }

    private func goOn() {
        guard held != nil else { return }
        letGo()
        speaker.resume()
    }

    private func letGo() {
        held?.cancel()
        held = nil
    }

    public func hangUp(because trouble: MicrophoneTrouble) async {
        stopReading()
        _ = speaker.stop()
        var waited = 0
        repeat {
            await pause(Self.troubleWaitSeconds)
            waited += 1
        } while channel == nil && !over && waited < Self.troubleWaits
        guard !over else { return }
        var last = condition ?? VoiceGearCondition()
        last.microphone = VoiceGearCondition.plain("gone-\(trouble.rawValue)-\(last.microphone)")
        take(.condition(last))
        await hangUp()
    }

    public func hangUp() async {
        guard !over else { return }
        stopReading()
        _ = speaker.stop()
        guard channel != nil else {
            finish(.owner)
            return
        }
        send(.end)
        await pause(patience.goodbyeSeconds)
        finish(.owner)
    }

    private func finish(_ reason: VoiceCallEnd) {
        guard !over else { return }
        over = true
        letGo()
        stopReading()
        _ = speaker.stop()
        publish.yield(.ended(reason))
        publish.finish()
        channel?.close()
        channel = nil
    }

    private func talk() async -> Watch {
        let channel: VoiceCallChannel
        do {
            channel = try await connect(callId)
        } catch {
            return .lost(wasConnected: false, refused: Self.refused(error))
        }
        guard !over else {
            channel.close()
            return .over
        }
        self.channel = channel
        startOutbox()
        defer {
            channel.close()
            if self.channel === channel { self.channel = nil }
        }
        var connected = false
        do {
            while let news = try await channel.receive() {
                connected = true
                hear(news)
                if over { return .over }
                if redials {
                    redials = false
                    callId = Self.newCallId()
                    return .redial
                }
            }
            return over ? .over : .lost(wasConnected: connected, refused: false)
        } catch {
            return over ? .over : .lost(wasConnected: connected, refused: !connected && Self.refused(error))
        }
    }

    private static func refused(_ error: Error) -> Bool {
        guard case let DeviceAPIError.server(status, _, _) = error else { return false }
        return (400 ..< 500).contains(status) && status != 408 && status != 429
    }

    private func hear(_ news: VoiceCallNews) {
        switch news {
        case let .state(live, now, sees):
            publish.yield(.sees(callId: sees ? callId : nil))
            publish.yield(live ? .live(now) : .connecting)
        case .stopShowing:
            publish.yield(.stopShowing)
        case let .settle(throughMs):
            settle(throughMs)
        case let .heard(piece):
            if piece.isFinal, !piece.text.isEmpty { heardByServer.append(piece) }
            publish.yield(.heard(piece))
        case let .speaking(reply, readsMessageId):
            stopReading()
            goOn()
            speaker.begin(reply: reply)
            read(reply: reply, shown: readsMessageId == nil)
            publish.yield(.speaking(reply: reply, readsMessageId: readsMessageId, atMs: micMs))
        case let .saying(reply, text):
            guard reading?.reply == reply else { return }
            if reading?.shown == true { publish.yield(.saying(reply: reply, text: text)) }
            readMore(text)
        case let .said(reply):
            if reading?.reply == reply { finishReading() }
        case let .stop(reply):
            stopReading()
            letGo()
            send(.stopped(reply: reply, playedMs: speaker.stop()))
            publish.yield(.stopped(reply: reply))
        case let .kept(kept):
            unkept.removeAll { $0.piece.middleMs <= kept.throughMs }
            publish.yield(.kept(kept))
        case let .ended(reason):
            switch reason {
            case .closing, .phoneGone:
                unkept.removeAll { $0.sent }
                redials = true
            case .owner, .quiet, .elsewhere, .failed, .microphone:
                finish(reason)
            }
        }
    }

    private func read(reply: Int, shown: Bool) {
        let (sentences, feed) = AsyncStream.makeStream(of: String.self)
        let speaking = Task { [speech] in
            for await sentence in sentences {
                guard !Task.isCancelled else { return }
                for await sound in speech.sound(saying: sentence) {
                    guard play(sound, reply: reply) else { return }
                }
            }
            guard !Task.isCancelled else { return }
            await finishedSaying(reply)
        }
        reading = Reading(reply: reply, shown: shown, sentences: feed, speaking: speaking)
    }

    private func readMore(_ text: String) {
        guard var next = reading else { return }
        next.text += text
        let sentences = next.reader.next(fullText: next.text)
        reading = next
        for sentence in sentences { next.sentences.yield(sentence) }
    }

    private func finishReading() {
        guard var last = reading else { return }
        let sentences = last.reader.finish(fullText: last.text)
        reading = last
        for sentence in sentences { last.sentences.yield(sentence) }
        last.sentences.finish()
    }

    private func stopReading() {
        reading?.speaking.cancel()
        reading?.sentences.finish()
        reading = nil
    }

    private func play(_ sound: Data, reply: Int) -> Bool {
        guard reading?.reply == reply else { return false }
        speaker.play(sound)
        return true
    }

    private func finishedSaying(_ reply: Int) async {
        await speaker.finishPlaying(reply: reply)
        guard reading?.reply == reply else { return }
        reading = nil
        letGo()
        send(.played(reply: reply, playedMs: speaker.stop()))
    }

    private func startOutbox() {
        let earlier = unconnected
        unconnected = []
        outbox = [.frame(.mic(atMs: micMs - Self.milliseconds(earlier)))] + (heardBy.map { [.frame(.called($0))] } ?? []) + (condition.map { [.frame(.condition(told($0)))] } ?? []) + earlier.map { .earlierSound($0) } + unkept.map { .frame(.heard($0.piece)) }
        queuedSoundBytes = 0
        pump()
    }

    private func send(_ frame: VoiceCallFrame) {
        guard channel != nil else { return }
        if case let .heard(piece) = frame, !piece.isFinal,
           case let .frame(.heard(waiting))? = outbox.last, !waiting.isFinal {
            outbox.removeLast()
        }
        outbox.append(.frame(frame))
        pump()
    }

    private func sendSound(_ sound: Data) {
        let startsAt = micMs
        micMs += sound.count / Self.micBytesPerMs
        guard channel != nil else {
            unconnected.append(sound)
            while unconnected.count > 1, Self.milliseconds(unconnected) > Self.keepsUnconnectedMs { unconnected.removeFirst() }
            return
        }
        if waitingSoundMs > patience.backlogMs {
            outbox.removeAll { if case .sound = $0 { true } else { false } }
            queuedSoundBytes = 0
            outbox.append(.frame(.mic(atMs: startsAt)))
        }
        outbox.append(.sound(sound))
        queuedSoundBytes += sound.count
        pump()
    }

    private static func milliseconds(_ sounds: [Data]) -> Int {
        sounds.reduce(0) { $0 + $1.count / micBytesPerMs }
    }

    private func pump() {
        guard !pumping, let channel, !outbox.isEmpty else { return }
        pumping = true
        Task {
            await drain(into: channel)
            pumping = false
            pump()
        }
    }

    private func drain(into channel: VoiceCallChannel) async {
        while self.channel === channel, let next = outbox.first {
            outbox.removeFirst()
            do {
                switch next {
                case let .frame(frame):
                    try await channel.send(frame)
                    if case let .heard(piece) = frame, piece.isFinal, let index = unkept.firstIndex(where: { $0.piece == piece }) {
                        unkept[index].sent = true
                    }
                case let .sound(sound):
                    queuedSoundBytes = max(0, queuedSoundBytes - sound.count)
                    try await channel.send(sound: sound)
                case let .earlierSound(sound):
                    try await channel.send(sound: sound)
                }
            } catch {
                if self.channel === channel { outbox = [] }
                channel.close()
                return
            }
        }
    }
}
