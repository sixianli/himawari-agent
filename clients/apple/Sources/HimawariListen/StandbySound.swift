#if os(iOS)
@preconcurrency import AVFoundation
import Foundation
import HimawariCore
import HimawariListenEngine

struct StandbyWake: Sendable {
    let name: NameHeard
    let route: StandbyRoute
    let chimeMs: Int
}

enum StandbyNews: Sendable {
    case woke(StandbyWake)
    case nearly(NameHeard, StandbyRoute)
    case interrupted
    case back
    case route(StandbyRoute)
    case lost
}

final class StandbySound: @unchecked Sendable {
    typealias Hear = @Sendable (_ samples: [Float], _ rate: Double) -> Void

    private static let remembersSeconds: TimeInterval = 4
    private static let nameLasts: TimeInterval = 1.3
    private static let listensEvery: TimeInterval = 0.1

    private struct Call {
        let hear: Hear
        let someoneSpeaks: @Sendable () -> Void
        let tell: @Sendable (VoiceGearNews) -> Void
        let condition: @Sendable (String) -> Void
    }

    private let lock = NSLock()
    private let freshEar: @Sendable () -> NameEar?
    private let tell: @Sendable (StandbyNews) -> Void
    private let packer = VoiceMicrophonePacker()
    private var ear: NameEar?
    private var earStartedAfter: (heard: TimeInterval, judged: TimeInterval) = (0, 0)
    private var recent: RecentSound?
    private var wantsName = false
    private var woken: [(samples: [Float], rate: Double)]?
    private var lead: TimeInterval = 0
    private var nameAgo: TimeInterval = 0
    private var listener: Hear?
    private var call: Call?
    private var lastCondition = "standby"
    private var running = false
    private let rig: Rig

    private final class Rig: @unchecked Sendable {
        var sound: (any StandbyHearing)!
    }

    init(ear: @escaping @Sendable () -> NameEar?, tell: @escaping @Sendable (StandbyNews) -> Void) {
        freshEar = ear
        self.tell = tell
        rig = Rig()
        rig.sound = Self.makeRig(
            onMicrophone: { [weak self] in self?.heard($0, rate: $1) },
            someoneSpeaks: { [weak self] in self?.someoneSpeaks() },
            tell: { [weak self] in self?.microphone($0) },
            condition: { [weak self] in self?.condition($0) },
            happened: { [weak self] in self?.happened($0) }
        )
    }

    private static func makeRig(
        onMicrophone: @escaping Hear,
        someoneSpeaks: @escaping @Sendable () -> Void,
        tell: @escaping @Sendable (VoiceGearNews) -> Void,
        condition: @escaping @Sendable (String) -> Void,
        happened: @escaping @Sendable (StandbySoundNews) -> Void
    ) -> any StandbyHearing {
        #if DEBUG
        if let senses = StagedSenses.launched() {
            return StagedCallSound(senses: senses, onMicrophone: onMicrophone, someoneSpeaks: someoneSpeaks, condition: condition)
        }
        #endif
        return VoiceCallSound(role: .standby, onMicrophone: onMicrophone, someoneSpeaks: someoneSpeaks, tell: tell, condition: condition, happened: happened)
    }

    static func mayListen() async -> Bool {
        #if DEBUG
        if StagedSenses.launched() != nil { return true }
        #endif
        return await AVAudioApplication.requestRecordPermission()
    }

    var isOpen: Bool { lock.withLock { running } }
    var route: StandbyRoute { rig.sound.route }

    var worked: (listened: TimeInterval, judged: TimeInterval) {
        lock.withLock { (earStartedAfter.heard + (ear?.heardSeconds ?? 0), earStartedAfter.judged + (ear?.judgedSeconds ?? 0)) }
    }

    func open() async throws {
        guard !isOpen else { return }
        try await rig.sound.start()
        lock.withLock { running = true }
    }

    func close() async {
        lock.withLock {
            running = false
            forget()
        }
        await rig.sound.close()
    }

    func hearsName(_ wanted: Bool) {
        lock.withLock {
            wantsName = wanted
            if wanted, ear == nil { ear = freshEar() }
            if !wanted { retireEar() }
        }
    }

    func listen(_ hear: Hear?) {
        lock.withLock { listener = hear }
    }

    func beginCall(hear: @escaping Hear, someoneSpeaks: @escaping @Sendable () -> Void, tell: @escaping @Sendable (VoiceGearNews) -> Void, condition: @escaping @Sendable (String) -> Void) -> any VoiceCallHearing {
        StandbyCallSound(sound: self) { [weak self] in
            self?.begin(Call(hear: hear, someoneSpeaks: someoneSpeaks, tell: tell, condition: condition))
        }
    }

    var leadSeconds: TimeInterval { lock.withLock { lead } }

    func letCallGo() {
        lock.withLock { woken = nil }
    }

    private func begin(_ call: Call) {
        let (pieces, condition) = lock.withLock {
            self.call = call
            defer { woken = nil }
            return (woken ?? [], lastCondition)
        }
        rig.sound.talk()
        call.condition(condition)
        for piece in pieces { call.hear(piece.samples, piece.rate) }
    }

    fileprivate func endCall() {
        lock.withLock {
            call = nil
            woken = nil
            forget()
            if wantsName { ear = freshEar() }
        }
        rig.sound.rest()
    }

    fileprivate var speaker: any StandbyHearing { rig.sound }

    private func retireEar() {
        guard let ear else { return }
        earStartedAfter = (earStartedAfter.heard + ear.heardSeconds, earStartedAfter.judged + ear.judgedSeconds)
        self.ear = nil
    }

    private func forget() {
        retireEar()
        recent = nil
        lead = 0
    }

    private func heard(_ samples: [Float], rate: Double) {
        let (call, listener, names) = lock.withLock { take(samples, rate: rate) }
        call?.hear(samples, rate)
        listener?(samples, rate)
        for name in names {
            guard name.isCall else {
                tell(.nearly(name, route))
                continue
            }
            let sinceName = lock.withLock { nameAgo }
            Task { await rig.sound.ring(StandbyTone.heard) }
            let waits = AVAudioSession.sharedInstance().outputLatency
            tell(.woke(StandbyWake(name: name, route: route, chimeMs: Int(((sinceName + waits) * 1000).rounded()))))
        }
    }

    private func take(_ samples: [Float], rate: Double) -> (Call?, Hear?, [NameHeard]) {
        if let call { return (call, nil, []) }
        if woken != nil {
            woken?.append((samples, rate))
            return (nil, nil, [])
        }
        var names: [NameHeard] = []
        let step = max(1, Int(rate * Self.listensEvery))
        for from in stride(from: 0, to: samples.count, by: step) {
            let piece = Array(samples[from ..< min(samples.count, from + step)])
            if woken == nil { names += listen(piece, rate: rate) } else { woken?.append((piece, rate)) }
        }
        return (nil, woken == nil ? listener : nil, names)
    }

    private func listen(_ samples: [Float], rate: Double) -> [NameHeard] {
        if recent?.rate != rate { recent = RecentSound(rate: rate, keepsSeconds: Self.remembersSeconds) }
        recent?.hear(samples)
        guard wantsName else { return [] }
        let names = ear?.hear(VoicePCM.samples(packer.pack(samples, rate: rate))) ?? []
        guard let name = names.first(where: \.isCall), let ear, let recent else { return names }
        nameAgo = max(0, ear.heardSeconds - name.endsAt)
        let now = recent.endsAt
        let kept = recent.since(now - nameAgo - Self.nameLasts)
        lead = max(0, Double(kept.count) / rate - nameAgo)
        woken = [(kept, rate)]
        self.recent = nil
        retireEar()
        return [name]
    }

    private func microphone(_ news: VoiceGearNews) {
        if let call = lock.withLock({ call }) { return call.tell(news) }
        switch news {
        case .lost, .deaf(true): tell(.lost)
        case .muted, .deaf(false), .canCutIn: break
        }
    }

    private func someoneSpeaks() {
        lock.withLock { call }?.someoneSpeaks()
    }

    private func condition(_ text: String) {
        let call = lock.withLock {
            lastCondition = text
            return self.call
        }
        call?.condition(text)
    }

    private func happened(_ news: StandbySoundNews) {
        switch news {
        case .interrupted: tell(.interrupted)
        case .back: tell(.back)
        case .route: tell(.route(route))
        }
    }
}

private final class StandbyCallSound: VoiceCallHearing, @unchecked Sendable {
    private let sound: StandbySound
    private let call: @Sendable () -> Void

    init(sound: StandbySound, call: @escaping @Sendable () -> Void) {
        self.sound = sound
        self.call = call
    }

    func start() async throws {
        try await sound.open()
        call()
    }

    func close() async { sound.endCall() }
    func mute(_ muted: Bool) { sound.speaker.mute(muted) }
    func levels() -> [Double] { sound.speaker.levels() }
    func ring(_ tone: Data) async { await sound.speaker.ring(StandbyTone.resting) }
    func begin(reply: Int) { sound.speaker.begin(reply: reply) }
    func play(_ sound: Data) { self.sound.speaker.play(sound) }
    func pause() { sound.speaker.pause() }
    func resume() { sound.speaker.resume() }
    func stop() -> Int { sound.speaker.stop() }
    func finishPlaying(reply: Int) async { await sound.speaker.finishPlaying(reply: reply) }
}
#endif
