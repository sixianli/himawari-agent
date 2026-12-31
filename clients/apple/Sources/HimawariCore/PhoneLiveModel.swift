import Foundation
import Observation

public protocol PhoneLiveGear: AnyObject, Sendable {
    func play(_ voice: PhoneLiveEvent.Voice, _ sound: Data)
    func hush()
    func openMicrophone(_ captured: @escaping @Sendable (Data) -> Void) async throws
    func closeMicrophone() async
    func close() async
}

public struct PhoneLiveActions: Sendable {
    public let connect: @Sendable (_ callId: String) async throws -> PhoneLiveChannel
    public let isOver: @Sendable (_ callId: String) async throws -> Bool
    public let answer: @Sendable (_ callId: String, _ questionId: String, _ yes: Bool) async throws -> Void
    public let hangUp: @Sendable (_ callId: String) async throws -> Void

    public init(
        connect: @escaping @Sendable (String) async throws -> PhoneLiveChannel,
        isOver: @escaping @Sendable (String) async throws -> Bool,
        answer: @escaping @Sendable (String, String, Bool) async throws -> Void,
        hangUp: @escaping @Sendable (String) async throws -> Void
    ) {
        self.connect = connect
        self.isOver = isOver
        self.answer = answer
        self.hangUp = hangUp
    }
}

@MainActor
@Observable
public final class PhoneLiveModel {
    public enum Phase: Equatable, Sendable {
        case connecting
        case live
        case over
    }

    public enum Notice: Equatable, Sendable {
        case notHungUp
        case notAnswered
        case notWritten
        case noMicrophone
    }

    public let opening: PhoneCallOpening
    public private(set) var phase: Phase = .connecting
    public private(set) var call: PhoneLiveCall?
    public private(set) var listening = false
    public private(set) var takingOver = false
    public private(set) var hangingUp = false
    public private(set) var answered: String?
    public var notice: Notice?

    @ObservationIgnored private let actions: PhoneLiveActions
    @ObservationIgnored private let gear: PhoneLiveGear
    @ObservationIgnored private let pause: @Sendable (TimeInterval) async -> Void
    @ObservationIgnored private var channel: PhoneLiveChannel?
    @ObservationIgnored private var voice: Task<Void, Never>?

    public init(
        opening: PhoneCallOpening,
        actions: PhoneLiveActions,
        gear: PhoneLiveGear,
        pause: @escaping @Sendable (TimeInterval) async -> Void = { seconds in try? await Task.sleep(for: .seconds(seconds)) }
    ) {
        self.opening = opening
        self.actions = actions
        self.gear = gear
        self.pause = pause
    }

    public var shop: String { call?.shop ?? opening.shop }

    public var question: PhoneLiveCall.Question? {
        call?.question.flatMap { $0.id == answered ? nil : $0 }
    }

    public func run() async {
        var failures = 0
        while !Task.isCancelled, phase != .over {
            let wasLive = await watch()
            guard !Task.isCancelled, phase != .over else { break }
            await letGo()
            if await (try? actions.isOver(opening.callId)) == true {
                phase = .over
                break
            }
            phase = .connecting
            failures = wasLive ? 1 : failures + 1
            await pause(DeviceEventStream.backoff(failures: failures))
        }
        await letGo()
        await gear.close()
    }

    private func watch() async -> Bool {
        guard let channel = try? await actions.connect(opening.callId) else { return false }
        self.channel = channel
        defer {
            channel.close()
            if self.channel === channel { self.channel = nil }
        }
        var wasLive = false
        do {
            if listening { try await channel.send(.listen(true)) }
            while !Task.isCancelled, let event = try await channel.receive() {
                switch event {
                case let .call(call?):
                    wasLive = true
                    phase = .live
                    self.call = call
                    if call.question == nil { answered = nil }
                case .call(nil):
                    if wasLive || call != nil {
                        phase = .over
                        return wasLive
                    }
                    if try await actions.isOver(opening.callId) {
                        phase = .over
                        return false
                    }
                case let .sound(voice, sound):
                    if listening { gear.play(voice, sound) }
                case .hush:
                    gear.hush()
                }
            }
        } catch {
            return wasLive
        }
        return wasLive
    }

    public func setListening(_ on: Bool) async {
        guard on != listening else { return }
        listening = on
        if !on { gear.hush() }
        try? await channel?.send(.listen(on))
    }

    public func write(_ words: String) async -> Bool {
        let note = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !note.isEmpty else { return false }
        do {
            guard let channel, phase == .live else { throw CancellationError() }
            try await channel.send(.write(note))
            return true
        } catch {
            notice = .notWritten
            return false
        }
    }

    public func setTakingOver(_ on: Bool) async {
        guard on != takingOver, phase == .live, let channel else { return }
        guard on else { return await handBack(over: channel) }
        takingOver = true
        let (sounds, captured) = AsyncStream.makeStream(of: Data.self, bufferingPolicy: .bufferingNewest(100))
        do {
            try await gear.openMicrophone { captured.yield($0) }
            guard takingOver, self.channel === channel else { return await gear.closeMicrophone() }
            await setListening(true)
            try await channel.send(.takeOver(true))
        } catch {
            captured.finish()
            takingOver = false
            await gear.closeMicrophone()
            notice = .noMicrophone
            return
        }
        voice = Task.detached {
            for await sound in sounds {
                do { try await channel.send(voice: sound) } catch { return }
            }
        }
    }

    public func answer(_ yes: Bool) async {
        guard let question else { return }
        answered = question.id
        do {
            try await actions.answer(opening.callId, question.id, yes)
        } catch {
            guard call?.question?.id == question.id else { return }
            answered = nil
            notice = .notAnswered
        }
    }

    public func hangUp() async {
        guard !hangingUp, phase != .over else { return }
        hangingUp = true
        defer { hangingUp = false }
        do {
            try await actions.hangUp(opening.callId)
            phase = .over
            channel?.close()
        } catch {
            notice = .notHungUp
        }
    }

    public func leave() {
        channel?.close()
    }

    private func handBack(over channel: PhoneLiveChannel) async {
        await letGo()
        try? await channel.send(.takeOver(false))
    }

    private func letGo() async {
        guard takingOver else { return }
        takingOver = false
        voice?.cancel()
        voice = nil
        await gear.closeMicrophone()
    }
}
