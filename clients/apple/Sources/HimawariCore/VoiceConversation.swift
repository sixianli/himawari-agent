import Foundation
import Observation

public enum VoiceGearNews: Sendable, Equatable {
    case muted(Bool)
    case deaf(Bool)
    case lost
}

public protocol VoiceCallGear: AnyObject, Sendable {
    var captured: AsyncStream<VoiceCaptured> { get }
    var news: AsyncStream<VoiceGearNews> { get }
    var speaker: VoiceCallSpeaker { get }
    var speech: VoiceSpeech { get }
    func mayListen() async -> Bool
    func open() async throws
    func settle(throughMs: Int)
    func mute(_ muted: Bool)
    func levels() -> [Double]
    func close() async
    func finishWords() async
}

public enum VoiceCallProblem: Error, Sendable, Equatable {
    case microphoneDenied
    case microphoneFailed
    case microphoneSilent
}

public enum MicrophoneTrouble: String, Sendable, Equatable, CaseIterable {
    case failed
    case silent
    case late
    case lost
}

public enum VoiceNote: String, Sendable, Equatable, CaseIterable {
    case betterComing
    case better
    case phone
    case phoneNoTime
    case deaf
}

public enum VoiceStatus: String, Codable, Sendable, Hashable, CaseIterable {
    case opening
    case connecting
    case listening
    case speaking
    case working
    case askingOwner
    case muted
    case reconnecting
}

@MainActor
@Observable
public final class VoiceConversation {
    public enum Notice: Sendable, Equatable {
        case usedUp(spokenSeconds: Int?)
        case microphoneDenied
        case microphoneFailed
        case failed
    }

    public enum Connection: Sendable, Equatable {
        case none
        case opening
        case connecting
        case live
        case reconnecting
    }

    public typealias Connect = @Sendable (_ threadId: String, _ callId: String) async throws -> VoiceCallChannel

    public private(set) var threadId: String?
    public private(set) var connection: Connection = .none
    public private(set) var voice: VoiceInUse = .machine
    public private(set) var voiceJustChanged = false
    public private(set) var muted = false
    public private(set) var hearing = false
    public private(set) var deaf = false
    public private(set) var startedAt: Date?
    public private(set) var captions = VoiceCaptions() {
        didSet {
            let spots = captions.lines.map(\.spot)
            if spots != captionSpots { captionSpots = spots }
        }
    }
    public private(set) var captionSpots: [VoiceCaptions.Spot] = []
    private var speakingReply: Int?
    public var notice: Notice?

    @ObservationIgnored private let connect: Connect
    @ObservationIgnored private let usage: @Sendable () async throws -> VoiceUsage
    @ObservationIgnored private let makeGear: @MainActor () -> VoiceCallGear
    @ObservationIgnored private let patience: VoiceCallPatience
    @ObservationIgnored private let hearingSeconds: TimeInterval
    @ObservationIgnored private let lingerSeconds: TimeInterval
    @ObservationIgnored private let ignoredSeconds: TimeInterval
    @ObservationIgnored private var gear: VoiceCallGear?
    @ObservationIgnored private var line: VoiceCallLine?
    @ObservationIgnored private var opening: Task<Void, Error>?
    @ObservationIgnored private var closing: Task<Void, Never>?
    @ObservationIgnored private var hearingEnds: Task<Void, Never>?
    @ObservationIgnored private var call = 0
    private var answered = false
    @ObservationIgnored private var unanswered: Task<Void, Never>?
    @ObservationIgnored private var voiceSettles: Task<Void, Never>?
    @ObservationIgnored public var isShown: @MainActor (_ messageId: String) -> Bool = { _ in false }
    @ObservationIgnored public var say: @MainActor (_ words: String, _ threadId: String) async -> Void = { _, _ in }

    public init(
        connect: @escaping Connect,
        usage: @escaping @Sendable () async throws -> VoiceUsage,
        gear: @escaping @MainActor () -> VoiceCallGear,
        patience: VoiceCallPatience = VoiceCallPatience(),
        hearingSeconds: TimeInterval = 1.2,
        lingerSeconds: TimeInterval = 4,
        ignoredSeconds: TimeInterval = 60
    ) {
        self.connect = connect
        self.usage = usage
        makeGear = gear
        self.patience = patience
        self.hearingSeconds = hearingSeconds
        self.lingerSeconds = lingerSeconds
        self.ignoredSeconds = ignoredSeconds
    }

    public var voiceNote: VoiceNote? {
        guard connection == .live else { return nil }
        if deaf, !muted { return .deaf }
        guard answered else { return nil }
        if voiceJustChanged { return .better }
        return switch voice {
        case .machine: nil
        case .phone(nil): .betterComing
        case .phone(.credit): .phoneNoTime
        case .phone: .phone
        }
    }

    public var active: Bool { connection != .none }

    public var speaking: Bool { speakingReply != nil }

    public func captionSpots(in threadId: String) -> [VoiceCaptions.Spot] {
        self.threadId == threadId ? captionSpots : []
    }

    public func caption(_ id: String) -> String {
        captions.lines.first { $0.id == id }?.text ?? ""
    }

    public func active(in threadId: String) -> Bool {
        active && self.threadId == threadId
    }

    public func levels() -> [Double] { gear?.levels() ?? [] }

    public func status(working: Bool, ownerAwaited: Bool) -> VoiceStatus {
        if connection == .reconnecting { return .reconnecting }
        if muted { return .muted }
        if connection == .opening { return .opening }
        if connection == .connecting { return .connecting }
        if speaking { return .speaking }
        if hearing { return .listening }
        if ownerAwaited { return .askingOwner }
        return working ? .working : .listening
    }

    public func start(in threadId: String) {
        guard !active else { return }
        call += 1
        let started = call
        self.threadId = threadId
        connection = .opening
        voice = .machine
        voiceJustChanged = false
        answered = false
        muted = false
        speakingReply = nil
        hearing = false
        deaf = false
        captions = VoiceCaptions()
        notice = nil
        startedAt = Date()
        let gear = makeGear()
        self.gear = gear
        let connect = connect
        let line = VoiceCallLine(
            connect: { callId in try await connect(threadId, callId) },
            speaker: gear.speaker,
            speech: gear.speech,
            settle: { [weak gear] throughMs in gear?.settle(throughMs: throughMs) },
            patience: patience
        )
        self.line = line
        let closing = closing
        let allowed = Task {
            guard await gear.mayListen() else { throw VoiceCallProblem.microphoneDenied }
        }
        let opening = Task { [patience] in
            try await allowed.value
            let late = Task { [weak self] in
                try await Task.sleep(for: .seconds(patience.microphoneSeconds))
                self?.lose(.late, call: started)
            }
            defer { late.cancel() }
            await closing?.value
            try Task.checkCancellation()
            try await gear.open()
        }
        self.opening = opening
        let linger = lingerSeconds
        let ignored = ignoredSeconds
        Task { [weak self] in
            await self?.talk(on: line, with: gear, once: allowed, opening: opening, call: started)
            try? await Task.sleep(for: .seconds(linger))
            guard self?.call == started else { return }
            self?.captions.dropAllButIgnored()
            try? await Task.sleep(for: .seconds(ignored))
            guard self?.call == started else { return }
            self?.captions = VoiceCaptions()
        }
    }

    public func claimIgnored() {
        guard let threadId, let words = captions.claimIgnored() else { return }
        if let line { Task { await line.claimed() } }
        Task { await say(words, threadId) }
    }

    private func talk(on line: VoiceCallLine, with gear: VoiceCallGear, once allowed: Task<Void, Error>, opening: Task<Void, Error>, call started: Int) async {
        do {
            try await allowed.value
        } catch {
            guard started == call, active else { return }
            leave()
            notice = .microphoneDenied
            return
        }
        guard call == started, active else { return }
        Task { [weak self] in
            do {
                try await opening.value
                self?.listenOnceHeard(call: started)
            } catch {
                self?.lose(error as? VoiceCallProblem == .microphoneSilent ? .silent : .failed, call: started)
            }
        }
        let feeding = Task.detached {
            for await captured in gear.captured { await line.take(captured) }
        }
        let running = Task.detached { await line.run() }
        let listening = Task { [weak self] in
            for await news in gear.news { self?.apply(news, call: started) }
        }
        for await update in line.updates { apply(update, call: started) }
        await running.value
        feeding.cancel()
        listening.cancel()
    }

    private func listenOnceHeard(call started: Int) {
        guard started == call, active else { return }
        connection = .live
        guard !answered else { return }
        let seconds = patience.answerSeconds
        unanswered = Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled, let self, self.call == started, self.connection == .live, !self.answered else { return }
            self.connection = .reconnecting
        }
    }

    private func inUse(_ next: VoiceInUse) {
        let improved = voice != .machine && next == .machine
        voice = next
        voiceSettles?.cancel()
        voiceJustChanged = improved
        if next == .phone(why: nil) {
            stopPromisingBetter(after: patience.betterVoiceSeconds)
            return
        }
        guard improved else { return }
        let linger = lingerSeconds
        voiceSettles = Task { [weak self] in
            try? await Task.sleep(for: .seconds(linger))
            guard !Task.isCancelled else { return }
            self?.voiceJustChanged = false
        }
    }

    private func stopPromisingBetter(after seconds: TimeInterval) {
        voiceSettles = Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled, let self, self.voice == .phone(why: nil) else { return }
            self.voice = .phone(why: .unreachable)
        }
    }

    private func apply(_ news: VoiceGearNews, call started: Int) {
        guard started == call, active else { return }
        switch news {
        case let .muted(muted):
            self.muted = muted
            if muted { hearing = false }
        case let .deaf(deaf):
            self.deaf = deaf
        case .lost:
            lose(.lost, call: started)
        }
    }

    public func toggleMute() { mute(!muted) }

    public func mute(_ muted: Bool) {
        guard active, muted != self.muted else { return }
        self.muted = muted
        gear?.mute(muted)
        if muted { hearing = false }
    }

    public func hangUp() {
        guard active, let line else { return }
        leave()
        Task { await line.hangUp() }
    }

    public func hangUpAndWait() async {
        hangUp()
        await closing?.value
    }

    public func messagesChanged() {
        guard !captions.isEmpty else { return }
        captions.drop(where: isShown)
    }

    private func lose(_ trouble: MicrophoneTrouble, call started: Int) {
        guard started == call, active, let line else { return }
        leave()
        notice = .microphoneFailed
        Task { await line.hangUp(because: trouble) }
    }

    private func leave() {
        connection = .none
        startedAt = nil
        muted = false
        speakingReply = nil
        hearing = false
        hearingEnds?.cancel()
        unanswered?.cancel()
        voiceSettles?.cancel()
        voiceJustChanged = false
        opening?.cancel()
        let closing = Task { [opening, gear] in
            _ = try? await opening?.value
            await gear?.close()
        }
        self.closing = closing
        Task { [gear] in
            await closing.value
            await gear?.finishWords()
        }
        line = nil
        gear = nil
        opening = nil
    }

    private func apply(_ update: VoiceCallUpdate, call started: Int) {
        guard started == call else { return }
        switch update {
        case .connecting:
            if active {
                answered = true
                if connection != .opening { connection = .connecting }
            }
        case let .live(voice):
            guard active else { return }
            answered = true
            if connection != .opening { connection = .live }
            inUse(voice)
        case .reconnecting:
            guard active, connection != .opening else { return }
            connection = .reconnecting
            speakingReply = nil
        case let .heard(piece):
            captions.heard(piece)
            heardSomething(piece)
        case let .ignored(words):
            captions.ignored(words)
        case let .speaking(reply, readsMessageId, atMs):
            if active { speakingReply = reply }
            if readsMessageId == nil { captions.speaking(reply: reply, atMs: atMs) }
        case let .saying(reply, text):
            captions.saying(reply: reply, text: text)
        case let .said(reply):
            if speakingReply == reply { speakingReply = nil }
        case let .stopped(reply):
            speakingReply = nil
            captions.stopped(reply: reply)
        case let .kept(kept):
            captions.kept(kept)
            captions.drop(where: isShown)
        case let .ended(reason):
            ended(reason)
        }
    }

    private func heardSomething(_ piece: VoiceHeard) {
        guard active, !muted, !piece.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        hearing = true
        hearingEnds?.cancel()
        let seconds = hearingSeconds
        hearingEnds = Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled else { return }
            self?.hearing = false
        }
    }

    private func ended(_ reason: VoiceCallEnd) {
        guard active else { return }
        leave()
        switch reason {
        case .credit:
            notice = .usedUp(spokenSeconds: nil)
            let ended = call
            Task { [weak self, usage] in
                guard let spoken = try? await usage().spokenSeconds else { return }
                guard let self, self.call == ended, case .usedUp = self.notice else { return }
                self.notice = .usedUp(spokenSeconds: spoken)
            }
        case .failed:
            notice = .failed
        case .owner, .quiet, .phoneGone, .elsewhere, .closing, .microphone:
            break
        }
    }
}
