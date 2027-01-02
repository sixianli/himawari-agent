import Foundation
import Observation

public enum VoiceGearNews: Sendable, Equatable {
    case muted(Bool)
    case deaf(Bool)
    case canCutIn(Bool)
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
    func ring(_ sound: Data) async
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

public enum VoiceStatus: String, Codable, Sendable, Hashable, CaseIterable {
    case opening
    case connecting
    case listening
    case thinking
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
    public private(set) var now: VoiceCallNow = .listening
    public private(set) var muted = false
    public private(set) var deaf = false
    public private(set) var canCutIn = true
    public private(set) var startedAt: Date?
    public private(set) var canShow = false
    public let sight: CallSight?
    public private(set) var captions = VoiceCaptions() {
        didSet {
            let spots = captions.lines.map(\.spot)
            if spots != captionSpots { captionSpots = spots }
        }
    }
    public private(set) var captionSpots: [VoiceCaptions.Spot] = []
    public var notice: Notice?

    @ObservationIgnored private let connect: Connect
    @ObservationIgnored private let makeGear: @MainActor () -> VoiceCallGear
    @ObservationIgnored private let patience: VoiceCallPatience
    @ObservationIgnored private let lingerSeconds: TimeInterval
    @ObservationIgnored private let ignoredSeconds: TimeInterval
    @ObservationIgnored private var gear: VoiceCallGear?
    @ObservationIgnored private var line: VoiceCallLine?
    @ObservationIgnored private var opening: Task<Void, Error>?
    @ObservationIgnored private var closing: Task<Void, Never>?
    @ObservationIgnored private var call = 0
    private var answered = false
    @ObservationIgnored private var unanswered: Task<Void, Never>?
    @ObservationIgnored public var isShown: @MainActor (_ messageId: String) -> Bool = { _ in false }
    @ObservationIgnored public var say: @MainActor (_ words: String, _ threadId: String) async -> Void = { _, _ in }

    public init(
        connect: @escaping Connect,
        gear: @escaping @MainActor () -> VoiceCallGear,
        sight: CallSight? = nil,
        patience: VoiceCallPatience = VoiceCallPatience(),
        lingerSeconds: TimeInterval = 4,
        ignoredSeconds: TimeInterval = 60
    ) {
        self.connect = connect
        makeGear = gear
        self.sight = sight
        self.patience = patience
        self.lingerSeconds = lingerSeconds
        self.ignoredSeconds = ignoredSeconds
    }

    public var active: Bool { connection != .none }

    public var hearsNothing: Bool { connection == .live && deaf && !muted }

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

    public var status: VoiceStatus {
        switch connection {
        case .reconnecting: return .reconnecting
        case _ where muted: return .muted
        case .none, .opening: return .opening
        case .connecting: return .connecting
        case .live: break
        }
        return switch now {
        case .listening: .listening
        case .thinking: .thinking
        case .speaking: .speaking
        case .working: .working
        case .asking: .askingOwner
        }
    }

    public var doing: String? {
        guard status == .working, case let .working(what) = now, !what.isEmpty else { return nil }
        return what
    }

    public func start(in threadId: String, with ready: VoiceCallGear? = nil) {
        guard !active else { return }
        call += 1
        let started = call
        self.threadId = threadId
        connection = .opening
        now = .listening
        answered = false
        muted = false
        deaf = false
        canCutIn = true
        captions = VoiceCaptions()
        notice = nil
        startedAt = Date()
        let gear = ready ?? makeGear()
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

    private func apply(_ news: VoiceGearNews, call started: Int) {
        guard started == call, active else { return }
        switch news {
        case let .muted(muted):
            self.muted = muted
        case let .deaf(deaf):
            self.deaf = deaf
        case let .canCutIn(canCutIn):
            self.canCutIn = canCutIn
        case .lost:
            lose(.lost, call: started)
        }
    }

    public func toggleMute() { mute(!muted) }

    public func mute(_ muted: Bool) {
        guard active, muted != self.muted else { return }
        self.muted = muted
        gear?.mute(muted)
    }

    public func hangUp() {
        hangUp(rings: true)
    }

    public func hangUpAndWait() async {
        hangUp(rings: false)
        await closing?.value
    }

    private func hangUp(rings: Bool) {
        guard active, let line else { return }
        leave(rings: rings)
        Task { await line.hangUp() }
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

    private func leave(rings: Bool = false) {
        connection = .none
        startedAt = nil
        muted = false
        canShow = false
        sight?.hungUp()
        unanswered?.cancel()
        opening?.cancel()
        let closing = Task { [opening, gear] in
            let opened = (try? await opening?.value) != nil
            if rings, opened { await gear?.ring(HangUpTone.sound) }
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
        case let .sees(callId):
            guard active, let line, let sight else { return }
            canShow = callId != nil
            sight.follow(callId: callId) { await line.showing($0) }
        case .stopShowing:
            sight?.close()
        case let .live(now):
            guard active else { return }
            answered = true
            if connection != .opening { connection = .live }
            self.now = now
        case .reconnecting:
            guard active, connection != .opening else { return }
            connection = .reconnecting
        case let .heard(piece):
            captions.heard(piece)
        case let .ignored(words):
            captions.ignored(words)
        case let .speaking(reply, readsMessageId, atMs):
            if readsMessageId == nil { captions.speaking(reply: reply, atMs: atMs) }
        case let .saying(reply, text):
            captions.saying(reply: reply, text: text)
        case let .stopped(reply):
            captions.stopped(reply: reply)
        case let .kept(kept):
            captions.kept(kept)
            captions.drop(where: isShown)
        case let .ended(reason):
            ended(reason)
        }
    }

    private func ended(_ reason: VoiceCallEnd) {
        guard active else { return }
        leave(rings: reason == .owner || reason == .quiet)
        if reason == .failed { notice = .failed }
    }
}
