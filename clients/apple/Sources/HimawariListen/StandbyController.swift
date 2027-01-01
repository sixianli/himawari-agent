#if os(iOS)
@preconcurrency import AVFoundation
import Foundation
import HimawariCore
import HimawariDesign
import HimawariListenEngine
import HimawariListenUI
import Observation
import UIKit

@MainActor
@Observable
public final class StandbyController {
    public typealias StartCall = @MainActor (_ gear: VoiceCallGear) async -> Bool

    public private(set) var plan = StandbyPlan()
    public private(set) var switchedOn: Bool
    public private(set) var record: StandbyRecord
    private(set) var route = StandbyRoute()

    @ObservationIgnored public var onAlive: @MainActor () async -> Void = {}
    @ObservationIgnored public var onForward: @MainActor () async -> Void = {}
    @ObservationIgnored public var startCall: StartCall = { _ in false }
    @ObservationIgnored public var likeness: @MainActor () -> VoiceOwnerEar.Likeness? = { nil }
    @ObservationIgnored var heardNews: (@MainActor (StandbyNews) async -> Void)?
    @ObservationIgnored private let api: DeviceAPI
    @ObservationIgnored private let kept: UserDefaults
    @ObservationIgnored private let notices = StandbyNotices()
    @ObservationIgnored private let sound: StandbySound
    @ObservationIgnored private let news: AsyncStream<StandbyNews>
    @ObservationIgnored private var log: StandbyLog
    @ObservationIgnored private var listeningOn = false
    @ObservationIgnored private var borrowed = false
    @ObservationIgnored private var aside = false
    @ObservationIgnored private var opening: Task<Void, Never>?
    @ObservationIgnored private var tasks: [Task<Void, Never>] = []
    @ObservationIgnored private var observers: [NSObjectProtocol] = []
    @ObservationIgnored private var callAudio: VoiceCallAudio?
    @ObservationIgnored private var sending = false
    @ObservationIgnored private var reported: (listened: TimeInterval, judged: TimeInterval) = (0, 0)
    @ObservationIgnored private var lastHour = Date()

    private static let switchKey = "standby.on"
    private static let recordKey = "standby.record"
    private static let logKey = "standby.log"
    private static let aliveKey = "standby.aliveAt"
    private static let aliveEvery = Duration.seconds(240)
    static let aliveLasts: TimeInterval = 600
    private static let hour: TimeInterval = 3_600

    public init(api: DeviceAPI, kept: UserDefaults = .standard) {
        self.api = api
        self.kept = kept
        switchedOn = kept.bool(forKey: Self.switchKey) && Self.isReady
        record = Self.read(StandbyRecord.self, Self.recordKey, in: kept) ?? StandbyRecord()
        log = Self.read(StandbyLog.self, Self.logKey, in: kept) ?? StandbyLog()
        let (news, tell) = AsyncStream.makeStream(of: StandbyNews.self)
        self.news = news
        sound = StandbySound(ear: NameEarResources.ear, tell: { tell.yield($0) })
        follow()
        if switchedOn {
            noteLastStop()
            take(.turnedOn)
        }
    }

    static let exam: StandbyExam? = NameEarResources.exam.flatMap { exam in StandbyScene.allCases.contains(where: exam.passed) ? exam : nil }

    public static var isReady: Bool { exam != nil }

    public func reading(_ scene: StandbyScene) -> StandbyRecord.Reading {
        Self.exam.map { record.reading(scene, exam: $0) } ?? .notReliable
    }

    public func turn(on: Bool) {
        guard on != switchedOn, Self.exam != nil else { return }
        switchedOn = on
        kept.set(on, forKey: Self.switchKey)
        if on {
            lastHour = Date()
            Task { await notices.prepare() }
        } else {
            note(.stopped) { $0.why = .owner }
        }
        settleSwitch()
    }

    public func resume() { take(.cameForward) }

    public func talk() async -> Bool {
        note(.openedByAction) { [route] in $0.ears = route.ears }
        guard plan.state == .waiting else { return false }
        return await beginCall()
    }

    public func stepAside() async {
        guard plan.isOn || borrowed else { return }
        aside = true
        opening?.cancel()
        take(.called)
        await sound.close()
    }

    public func comeBack() async {
        guard aside else { return }
        aside = false
        take(.callOver)
    }

    public func close() {
        switchedOn = false
        listeningOn = false
        take(.turnedOff)
        for task in tasks { task.cancel() }
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
    }

    var hearsSource: AudioInputRoute { sound.route.source }

    func borrow(listening: Bool, _ hear: @escaping StandbySound.Hear) async throws {
        borrowed = true
        sound.listen(hear)
        do {
            try await sound.open()
        } catch {
            await giveBack()
            throw error
        }
        listeningOn = listening
        settleSwitch()
    }

    func giveBack() async {
        guard borrowed else { return }
        borrowed = false
        listeningOn = false
        sound.listen(nil)
        settleSwitch()
        if !plan.isOn, !aside, callAudio == nil { await sound.close() }
    }

    private func settleSwitch() {
        let wanted = (switchedOn || listeningOn) && Self.exam != nil
        if wanted != plan.isOn { take(wanted ? .turnedOn : .turnedOff) }
    }

    private func take(_ event: StandbyPlan.Event) {
        for step in plan.take(event) { follow(step) }
        sound.hearsName(plan.isOn && plan.hearsName)
    }

    private func follow(_ step: StandbyPlan.Step) {
        switch step {
        case let .open(after):
            opening?.cancel()
            opening = Task { [weak self] in
                if after > 0 { try? await Task.sleep(for: .seconds(after)) }
                guard !Task.isCancelled else { return }
                await self?.open()
            }
        case .close:
            opening?.cancel()
            closeIfUnused()
        case let .warnLater(trouble, after):
            note(.interrupted)
            notices.warn(trouble, after: after)
        case let .warn(trouble):
            note(.stopped) { $0.why = StandbyFact.Why(trouble) }
            if switchedOn { notices.warn(trouble, after: 0) }
        case .takeWarningBack:
            notices.takeBack()
        }
    }

    private func open() async {
        guard await StandbySound.mayListen() else { return take(.openingFailed(mayAsk: false)) }
        do {
            try await sound.open()
        } catch {
            guard !Task.isCancelled else { return }
            return take(.openingFailed(mayAsk: true))
        }
        guard !Task.isCancelled, !aside else { return }
        take(.opened)
        route = sound.route
        stayAlive()
    }

    private func beginCall() async -> Bool {
        let audio = VoiceCallAudio(
            likeness: likeness(),
            standby: sound,
            makeRoom: {},
            giveRoomBack: { [weak self] in self?.callEnded() }
        )
        callAudio = audio
        take(.called)
        guard await startCall(audio) else {
            await audio.ring(StandbyTone.resting)
            await audio.close()
            return false
        }
        return true
    }

    private func callEnded() {
        note(.callOver) { [callAudio] in $0.sentences = callAudio?.sentences }
        callAudio = nil
        take(.callOver)
        closeIfUnused()
    }

    private func closeIfUnused() {
        guard !plan.isOn || plan.state.isHalted, !borrowed, callAudio == nil else { return }
        Task { [sound] in await sound.close() }
    }

    private func follow() {
        tasks.append(Task { [weak self, news] in
            for await told in news { await self?.heard(told) }
        })
        tasks.append(Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: Self.aliveEvery)
                self?.stayAlive()
            }
        })
        UIDevice.current.isBatteryMonitoringEnabled = true
        let center = NotificationCenter.default
        let power: @Sendable (Notification) -> Void = { [weak self] _ in Task { @MainActor in self?.checkPower() } }
        observers = [
            center.addObserver(forName: .NSProcessInfoPowerStateDidChange, object: nil, queue: nil, using: power),
            center.addObserver(forName: ProcessInfo.thermalStateDidChangeNotification, object: nil, queue: nil, using: power),
            center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: nil) { [weak self] _ in
                Task { @MainActor in
                    self?.take(.cameForward)
                    await self?.onForward()
                    await self?.send()
                }
            },
        ]
        checkPower()
    }

    private func checkPower() {
        let now = ProcessInfo.processInfo
        take(.power(lowPower: now.isLowPowerModeEnabled, hot: [.serious, .critical].contains(now.thermalState)))
    }

    private func heard(_ told: StandbyNews) async {
        switch told {
        case let .woke(wake): await woke(wake)
        case let .nearly(name, route):
            record.nearly(at: Date())
            keep(record, Self.recordKey)
            note(.nearly) { Self.fill(&$0, name, route) }
        case .interrupted:
            take(.interruptionBegan)
            await heardNews?(told)
        case .back:
            if plan.state == .interrupted { note(.cameBack) }
            take(.interruptionEnded)
            await heardNews?(told)
        case let .route(route):
            self.route = route
            callAudio?.moved(toEars: route.ears)
            await heardNews?(told)
        case .lost:
            await heardNews?(told)
            guard plan.isOn else { return }
            await sound.close()
            take(.interruptionBegan)
            take(.interruptionEnded)
        }
    }

    private func woke(_ wake: StandbyWake) async {
        guard plan.state == .waiting, let exam = Self.exam else { return sound.letCallGo() }
        let now = Date()
        let sinceNearly = record.woke(exam.scene(ears: wake.route.ears, muffled: wake.name.muffled), at: now)
        keep(record, Self.recordKey)
        note(.woke) {
            Self.fill(&$0, wake.name, wake.route)
            $0.chimeMs = wake.chimeMs
            $0.afterNearlyMs = sinceNearly.map { Int($0 * 1000) }
        }
        Haptics.shared.report(.heardName)
        _ = await beginCall()
    }

    private static func fill(_ fact: inout StandbyFact, _ name: NameHeard, _ route: StandbyRoute) {
        fact.confidence = Int((name.confidence * 1000).rounded())
        fact.muffled = name.muffled
        fact.mic = route.microphone
        fact.ears = route.ears
    }

    public var inCall: Bool { callAudio != nil }

    public func liveState(call: VoiceStatus?) -> StandbyLiveState? {
        guard switchedOn else { return nil }
        return StandbyLiveState(plan.state, call: call, ears: route.ears)
    }

    private func stayAlive() {
        Task { await onAlive() }
        guard switchedOn, [.waiting, .talking].contains(plan.state) else { return }
        let now = Date()
        kept.set(now.timeIntervalSince1970, forKey: Self.aliveKey)
        notices.warn(.microphone, after: Self.aliveLasts)
        guard now.timeIntervalSince(lastHour) >= Self.hour else { return }
        lastHour = now
        let worked = sound.worked
        note(.hour) { [reported] in
            $0.listenedSeconds = Int(worked.listened - reported.listened)
            $0.judgedSeconds = Int(worked.judged - reported.judged)
        }
        reported = worked
    }

    private func noteLastStop() {
        let alive = kept.double(forKey: Self.aliveKey)
        guard alive > 0 else { return }
        log.note(StandbyFact(.stopped, at: Date(timeIntervalSince1970: alive)))
        keep(log, Self.logKey)
    }

    private func note(_ what: StandbyFact.What, _ fill: (inout StandbyFact) -> Void = { _ in }) {
        guard switchedOn || listeningOn || what == .stopped || what == .openedByAction else { return }
        let device = UIDevice.current
        var fact = StandbyFact(what, at: Date())
        fact.locked = !UIApplication.shared.isProtectedDataAvailable
        fact.charging = device.batteryState == .charging || device.batteryState == .full
        if device.batteryLevel >= 0 { fact.batteryPermille = Int((device.batteryLevel * 1000).rounded()) }
        fill(&fact)
        log.note(fact)
        keep(log, Self.logKey)
        Task { await send() }
    }

    private func send() async {
        guard !sending else { return }
        sending = true
        defer { sending = false }
        while case let facts = log.next, !facts.isEmpty {
            do { try await api.send(facts) } catch { return }
            log.sent(facts)
            keep(log, Self.logKey)
        }
    }

    private func keep(_ value: some Encodable, _ key: String) {
        if let data = try? JSONEncoder().encode(value) { kept.set(data, forKey: key) }
    }

    private static func read<Value: Decodable>(_ type: Value.Type, _ key: String, in kept: UserDefaults) -> Value? {
        kept.data(forKey: key).flatMap { try? JSONDecoder().decode(type, from: $0) }
    }
}
#endif
