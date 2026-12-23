import Foundation
import Observation

public protocol VoiceCallGear: AnyObject, Sendable {
    var captured: AsyncStream<VoiceCaptured> { get }
    var speaker: VoiceCallSpeaker { get }
    func open() async throws
    func settle(throughMs: Int)
    func mute(_ muted: Bool)
    func levels() -> [Double]
    func close() async
}

public enum VoiceCallProblem: Error, Sendable, Equatable {
    case microphoneDenied
    case microphoneFailed
}

public enum VoiceStatus: Sendable, Equatable {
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
        case connecting
        case live
        case reconnecting
    }

    public typealias Connect = @Sendable (_ threadId: String, _ callId: String) async throws -> VoiceCallChannel

    public private(set) var threadId: String?
    public private(set) var connection: Connection = .none
    public private(set) var muted = false
    public private(set) var speaking = false
    public private(set) var hearing = false
    public private(set) var startedAt: Date?
    public private(set) var captions = VoiceCaptions()
    public var notice: Notice?

    @ObservationIgnored private let connect: Connect
    @ObservationIgnored private let usage: @Sendable () async throws -> VoiceUsage
    @ObservationIgnored private let makeGear: @MainActor () -> VoiceCallGear
    @ObservationIgnored private let patience: VoiceCallPatience
    @ObservationIgnored private let hearingSeconds: TimeInterval
    @ObservationIgnored private let lingerSeconds: TimeInterval
    @ObservationIgnored private var gear: VoiceCallGear?
    @ObservationIgnored private var line: VoiceCallLine?
    @ObservationIgnored private var opening: Task<Void, Error>?
    @ObservationIgnored private var closing: Task<Void, Never>?
    @ObservationIgnored private var hearingEnds: Task<Void, Never>?
    @ObservationIgnored private var call = 0
    @ObservationIgnored public var isShown: @MainActor (_ messageId: String) -> Bool = { _ in false }

    public init(
        connect: @escaping Connect,
        usage: @escaping @Sendable () async throws -> VoiceUsage,
        gear: @escaping @MainActor () -> VoiceCallGear,
        patience: VoiceCallPatience = VoiceCallPatience(),
        hearingSeconds: TimeInterval = 1.2,
        lingerSeconds: TimeInterval = 4
    ) {
        self.connect = connect
        self.usage = usage
        makeGear = gear
        self.patience = patience
        self.hearingSeconds = hearingSeconds
        self.lingerSeconds = lingerSeconds
    }

    public var active: Bool { connection != .none }

    public func active(in threadId: String) -> Bool {
        active && self.threadId == threadId
    }

    public func levels() -> [Double] { gear?.levels() ?? [] }

    public func status(working: Bool, ownerAwaited: Bool) -> VoiceStatus {
        if connection == .reconnecting { return .reconnecting }
        if muted { return .muted }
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
        connection = .connecting
        muted = false
        speaking = false
        hearing = false
        captions = VoiceCaptions()
        notice = nil
        startedAt = Date()
        let gear = makeGear()
        self.gear = gear
        let connect = connect
        let line = VoiceCallLine(
            connect: { callId in try await connect(threadId, callId) },
            speaker: gear.speaker,
            settle: { [weak gear] throughMs in gear?.settle(throughMs: throughMs) },
            patience: patience
        )
        self.line = line
        let closing = closing
        let opening = Task {
            await closing?.value
            try await gear.open()
        }
        self.opening = opening
        let linger = lingerSeconds
        Task { [weak self] in
            await self?.talk(on: line, with: gear, once: opening, call: started)
            try? await Task.sleep(for: .seconds(linger))
            guard let self, self.call == started else { return }
            self.captions = VoiceCaptions()
        }
    }

    private func talk(on line: VoiceCallLine, with gear: VoiceCallGear, once opening: Task<Void, Error>, call started: Int) async {
        do {
            try await opening.value
        } catch {
            fail(error, call: started)
            return
        }
        guard call == started, active else { return }
        let feeding = Task.detached {
            for await captured in gear.captured { await line.take(captured) }
        }
        let running = Task.detached { await line.run() }
        for await update in line.updates { apply(update, call: started) }
        await running.value
        feeding.cancel()
    }

    public func toggleMute() {
        guard active else { return }
        muted.toggle()
        gear?.mute(muted)
        if muted { hearing = false }
    }

    public func hangUp() {
        guard active, let line else { return }
        leave()
        Task { await line.hangUp() }
    }

    public func messagesChanged() {
        guard !captions.isEmpty else { return }
        captions.drop(where: isShown)
    }

    private func fail(_ error: Error, call started: Int) {
        guard started == call, active else { return }
        leave()
        notice = error as? VoiceCallProblem == .microphoneDenied ? .microphoneDenied : .microphoneFailed
    }

    private func leave() {
        connection = .none
        startedAt = nil
        muted = false
        speaking = false
        hearing = false
        hearingEnds?.cancel()
        closing = Task { [opening, gear] in
            _ = try? await opening?.value
            await gear?.close()
        }
        line = nil
        gear = nil
        opening = nil
    }

    private func apply(_ update: VoiceCallUpdate, call started: Int) {
        guard started == call else { return }
        switch update {
        case .connecting:
            if active { connection = .connecting }
        case .live:
            if active { connection = .live }
        case .reconnecting:
            guard active else { return }
            connection = .reconnecting
            speaking = false
        case let .heard(piece):
            captions.heard(piece)
            heardSomething(piece)
        case let .speaking(reply, readsMessageId, atMs):
            speaking = active
            if readsMessageId == nil { captions.speaking(reply: reply, atMs: atMs) }
        case let .saying(reply, text):
            captions.saying(reply: reply, text: text)
        case .said:
            speaking = false
        case let .stopped(reply):
            speaking = false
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
        case .owner, .quiet, .phoneGone, .elsewhere, .closing:
            break
        }
    }
}
