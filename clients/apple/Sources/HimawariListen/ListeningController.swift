import Foundation
import HimawariChat
import HimawariCore
import HimawariDesign
import HimawariListenUI
import Observation
#if os(iOS)
@preconcurrency import AVFoundation
import HimawariListenEngine
import Speech
import UIKit
#endif

public enum EnrollmentState: Equatable {
    case idle
    case preparing
    case recording(EnrollmentProgress)
    case failed(EnrollmentFailure)
}

#if os(iOS)
extension EnrollmentFailure {
    static func of(_ error: Error) -> EnrollmentFailure {
        error is SpeechPipelineError ? .speech : .microphone
    }
}
#endif

@MainActor
@Observable
public final class ListeningController {
    public private(set) var session = ListeningSession()
    public private(set) var live: ListenLiveState?
    public private(set) var levels: [Double] = VoiceLevels.resting
    public private(set) var enrollment: EnrollmentState = .idle
    public private(set) var hasVoiceprint = false
    public private(set) var voiceprintIsOld = false
    public private(set) var startFailure: EnrollmentFailure?
    public var introShown = false
    public var recordingKitOpen = false {
        didSet {
            guard oldValue, !recordingKitOpen else { return }
            Task { await comeBackAfterCall() }
        }
    }

    @ObservationIgnored private let api: DeviceAPI
    @ObservationIgnored private let voiceprints: VoiceprintStore
    @ObservationIgnored private var meter: ListeningBatteryMeter
    @ObservationIgnored private var limits: ListeningLimits?
    @ObservationIgnored private var voiceprint: Voiceprint?
    @ObservationIgnored private var unsent: [SpeechUtteranceUpload] = []
    @ObservationIgnored private var tasks: [Task<Void, Never>] = []
    @ObservationIgnored private var enrollmentDraft: VoiceprintEnrollment?
    @ObservationIgnored private var enrollmentSubmitted = 0
    @ObservationIgnored private var enrollmentGeneration = 0
    @ObservationIgnored private var enrollmentChain: Task<Void, Never>?
    @ObservationIgnored private var speechEnd = SpeechEndDetector()
    @ObservationIgnored private let policy: ListeningPolicy
    @ObservationIgnored private var microphoneForEnrollmentOnly = false
    @ObservationIgnored private var steppedAsideForCall = false
    @ObservationIgnored public var endCall: (@MainActor () async -> Void)?
    #if os(iOS)
    @ObservationIgnored public let microphone: StandbyController
    @ObservationIgnored private var capturing = false
    @ObservationIgnored private var pipeline: SpeechPipeline?
    @ObservationIgnored private let window = SpeakerAudioWindow(seconds: 30)
    @ObservationIgnored private let embedder = CamPlusSpeakerEmbedder()
    @ObservationIgnored private let activity = ListenActivityController()
    @ObservationIgnored private let notices = ListenNotifications()
    #endif

    public static let usageEvery: Duration = .seconds(300)
    public static let powerEvery: Duration = .seconds(60)

    #if os(iOS)
    public init(api: DeviceAPI, standby: StandbyController, voiceprints: VoiceprintStore = ListeningController.defaultVoiceprintStore(), policy: ListeningPolicy = .designed) {
        self.api = api
        microphone = standby
        self.voiceprints = voiceprints
        self.policy = policy
        session = ListeningSession(policy: policy)
        meter = ListeningBatteryMeter(day: Self.day(Date()))
        settleIn()
        standby.heardNews = { [weak self] in await self?.handle($0) }
    }
    #else
    public init(api: DeviceAPI, voiceprints: VoiceprintStore = ListeningController.defaultVoiceprintStore(), policy: ListeningPolicy = .designed) {
        self.api = api
        self.voiceprints = voiceprints
        self.policy = policy
        session = ListeningSession(policy: policy)
        meter = ListeningBatteryMeter(day: Self.day(Date()))
        settleIn()
    }
    #endif

    private func settleIn() {
        use(try? voiceprints.load())
        ListenCommandCenter.shared.handler = { [weak self] command in
            await self?.perform(command)
        }
        #if os(iOS)
        ListenActivities.endExisting()
        #endif
    }

    public static func defaultVoiceprintStore() -> VoiceprintStore {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first ?? FileManager.default.temporaryDirectory
        return FileVoiceprintStore(url: base.appendingPathComponent("listening/voiceprint.json"))
    }

    static func day(_ date: Date) -> String {
        let parts = Calendar.current.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    public var isListening: Bool {
        if case .listening = session.state { return true }
        if case .interrupted = session.state { return true }
        return false
    }

    public func perform(_ command: ListenCommand) async {
        switch command {
        case .pause: pauseOneHour()
        case .stop: stop()
        case .resume: await start()
        case .openRecordingKit:
            if isListening { stop() }
            await stepAsideForCall()
            recordingKitOpen = true
        }
    }

    public func start() async {
        startFailure = nil
        #if os(iOS)
        await endCall?()
        do {
            await notices.prepare()
            microphoneForEnrollmentOnly = false
            try await openMicrophone()
            let now = Date()
            apply(session.handle(.ownerStarted(at: now)), at: now)
            schedulePeriodicWork()
            activity.start(state: liveState(phase: .listening, at: now))
            Task { try? await embedder.prepare() }
        } catch {
            startFailure = EnrollmentFailure.of(error)
            closeMicrophone()
        }
        #endif
    }

    public func stop() {
        let now = Date()
        apply(session.handle(.ownerStopped(at: now)), at: now)
        tearDown()
    }

    public func stepAsideForCall() async {
        stepAside()
        #if os(iOS)
        await microphone.stepAside()
        #endif
    }

    private func stepAside() {
        guard session.isCapturing else { return }
        let now = Date()
        apply(session.handle(.interruptionBegan(at: now)), at: now)
        closeMicrophone()
        #if os(iOS)
        activity.end()
        #endif
        steppedAsideForCall = true
    }

    public func comeBackAfterCall() async {
        #if os(iOS)
        await microphone.comeBack()
        #endif
        guard steppedAsideForCall else { return }
        steppedAsideForCall = false
        #if os(iOS)
        guard case .interrupted = session.state else { return }
        let reopened = await reopenMicrophone()
        let now = Date()
        guard reopened else { return apply(session.handle(.resumeFailed(at: now)), at: now) }
        apply(session.handle(.interruptionEnded(at: now, systemSuggestsResume: true)), at: now)
        live?.phase = .listening
        schedulePeriodicWork()
        if let live { activity.start(state: live) }
        #endif
    }

    public func pauseOneHour() {
        stop()
        #if os(iOS)
        let until = Date().addingTimeInterval(3600)
        notices.schedulePauseEnded(at: until)
        #endif
    }

    public func deleteVoiceprint() throws {
        try voiceprints.delete()
        use(nil)
    }

    private func use(_ next: Voiceprint?) {
        #if os(iOS)
        let fits = next?.model == embedder.model
        #else
        let fits = next != nil
        #endif
        voiceprint = fits ? next : nil
        hasVoiceprint = fits
        voiceprintIsOld = next != nil && !fits
    }

    #if os(iOS)
    public func ownerLikeness() -> VoiceOwnerEar.Likeness? {
        guard let voiceprint else { return nil }
        Task { [embedder] in try? await embedder.prepare() }
        return { [embedder] samples in
            guard let embedding = try? await embedder.embedding(samples: samples, sampleRate: CamPlusSpeakerEmbedder.sampleRate) else { return nil }
            return voiceprint.likeness(embedding, model: embedder.model)
        }
    }
    #endif

    public func beginEnrollment() async {
        guard enrollment != .preparing else { return }
        resetEnrollmentWork()
        enrollmentDraft = nil
        enrollment = .preparing
        #if os(iOS)
        await endCall?()
        do {
            try await embedder.prepare()
        } catch {
            enrollment = .failed(.model)
            return
        }
        if !isListening {
            do {
                microphoneForEnrollmentOnly = true
                try await openMicrophone()
            } catch {
                closeMicrophone()
                enrollment = .failed(EnrollmentFailure.of(error))
                return
            }
        }
        let draft = VoiceprintEnrollment(prompts: ListenText.enrollmentPrompts())
        enrollmentDraft = draft
        speechEnd = SpeechEndDetector(startingAt: window.endTime)
        levels = VoiceLevels.resting
        enrollment = .recording(EnrollmentProgress(index: 0, total: draft.prompts.count, prompt: draft.prompts[0], levels: levels))
        #else
        enrollment = .failed(.microphone)
        #endif
    }

    private func resetEnrollmentWork() {
        enrollmentGeneration += 1
        enrollmentChain?.cancel()
        enrollmentChain = nil
        enrollmentSubmitted = 0
    }

    public func skipEnrollment() {
        resetEnrollmentWork()
        enrollmentDraft = nil
        enrollment = .idle
        if microphoneForEnrollmentOnly { closeMicrophone() }
    }

    private func apply(_ transition: ListeningTransition, at now: Date) {
        if let haptic = transition.haptic {
            Haptics.shared.report(haptic)
        }
        if let notice = transition.notice {
            #if os(iOS)
            notices.post(notice, policy: policy, now: now)
            #endif
        }
        switch transition.state {
        case let .listening(since, mode, _):
            live = live.map { current in
                var next = current
                next.nameOnly = mode == .nameOnly
                return next
            } ?? liveState(phase: .listening, at: since)
        case .interrupted:
            live?.phase = .paused
        case .waitingForOwner, .stopped, .off:
            live = nil
            tearDown()
        }
        #if os(iOS)
        if let live { activity.update(live) }
        #endif
    }

    private func liveState(phase: ListenPhase, at now: Date) -> ListenLiveState {
        var since = now
        if case let .listening(started, _, _) = session.state { since = started }
        #if os(iOS)
        let route = microphone.hearsSource
        #else
        let route = AudioInputRoute.deviceMicrophone
        #endif
        return ListenLiveState(phase: phase, startedAt: since, source: route)
    }

    private func tearDown() {
        if enrollmentDraft != nil || enrollment == .preparing {
            resetEnrollmentWork()
            enrollmentDraft = nil
            enrollment = .idle
        }
        closeMicrophone()
        #if os(iOS)
        activity.end()
        #endif
        live = nil
    }

    private func closeMicrophone() {
        microphoneForEnrollmentOnly = false
        for task in tasks { task.cancel() }
        tasks.removeAll()
        #if os(iOS)
        if capturing {
            capturing = false
            Task { await microphone.giveBack() }
        }
        let pipeline = pipeline
        self.pipeline = nil
        Task { await pipeline?.finish() }
        #endif
    }

    #if os(iOS)
    private func openMicrophone() async throws {
        closeMicrophone()
        let locale = Locale(identifier: Locale.preferredLanguages.first ?? "zh-Hans")
        let created = try await SpeechPipeline.make(preferred: locale, sensitivity: .medium)
        window.reset(at: 0)
        try await created.start { [weak self] piece in
            await self?.receive(piece)
        }
        pipeline = created
        let (buffers, arrive) = AsyncStream.makeStream(of: CapturedBuffer.self, bufferingPolicy: .bufferingNewest(64))
        tasks.append(Task { [weak self] in
            for await captured in buffers {
                guard let self else { return }
                self.feed(captured)
            }
        })
        capturing = true
        try await microphone.borrow(listening: !microphoneForEnrollmentOnly) { samples, rate in
            guard let format = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1), let buffer = AVAudioPCMBuffer.holding(samples, format: format) else { return }
            arrive.yield(CapturedBuffer(buffer: buffer, hostTime: Date()))
        }
    }

    private func reopenMicrophone() async -> Bool {
        guard UIApplication.shared.applicationState != .background else { return false }
        do {
            try await openMicrophone()
            return true
        } catch {
            closeMicrophone()
            return false
        }
    }

    private func feed(_ captured: CapturedBuffer) {
        guard session.isCapturing || microphoneForEnrollmentOnly else { return }
        pipeline?.feed(captured.buffer)
        window.append(captured.buffer)
        if enrollmentDraft != nil, let level = AudioCapture.dbfs(captured.buffer) {
            let unit = max(0, min(1, (level + 60) / 60))
            levels = Array((levels + [unit]).suffix(levels.count))
            if case let .recording(progress) = enrollment {
                enrollment = .recording(EnrollmentProgress(index: progress.index, total: progress.total, prompt: progress.prompt, levels: levels))
                let duration = Double(captured.buffer.frameLength) / captured.buffer.format.sampleRate
                if let segment = speechEnd.feed(level: level, duration: duration) {
                    submitEnrollment(segment)
                }
            }
        }
    }

    private func handle(_ news: StandbyNews) async {
        guard capturing else { return }
        if microphoneForEnrollmentOnly {
            switch news {
            case .interrupted, .lost:
                closeMicrophone()
                resetEnrollmentWork()
                enrollmentDraft = nil
                enrollment = .failed(.interrupted)
            case .woke, .nearly, .back, .route:
                break
            }
            return
        }
        let now = Date()
        switch news {
        case .interrupted:
            apply(session.handle(.interruptionBegan(at: now)), at: now)
        case .back:
            apply(session.handle(.interruptionEnded(at: now, systemSuggestsResume: true)), at: now)
        case .lost:
            apply(session.handle(.resumeFailed(at: now)), at: now)
        case let .route(route):
            guard var live else { return }
            live.source = route.source.rawValue
            self.live = live
            activity.update(live)
        case .woke, .nearly:
            break
        }
    }

    private func receive(_ piece: TranscriptPiece) async {
        guard enrollmentDraft == nil, piece.isFinal, case let .listening(_, mode, _) = session.state, mode == .full else { return }
        let text = piece.text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        let score = await ownerScore(window.slice(from: piece.start, to: piece.end))
        await upload(HeardUtterance(
            utteranceId: HeardUtterance.newUtteranceId(),
            text: text,
            startedAt: Date().addingTimeInterval(-(piece.end - piece.start)),
            duration: piece.end - piece.start,
            language: pipeline?.locale.identifier(.bcp47),
            confidence: piece.confidence,
            source: microphone.hearsSource,
            speaker: score.map { HeardSpeaker(kind: .owner, score: $0) } ?? HeardSpeaker(kind: .unknown, score: nil)
        ))
    }

    private func submitEnrollment(_ segment: SpeechEndDetector.Segment) {
        guard let draft = enrollmentDraft, enrollmentSubmitted < draft.prompts.count, case let .recording(progress) = enrollment else { return }
        let samples = window.slice(from: segment.start, to: segment.end)
        guard Double(samples.count) >= CamPlusSpeakerEmbedder.minimumSeconds * CamPlusSpeakerEmbedder.sampleRate else {
            enrollment = .recording(EnrollmentProgress(index: progress.index, total: progress.total, prompt: progress.prompt, levels: levels, tooShort: true))
            return
        }
        enrollmentSubmitted += 1
        if enrollmentSubmitted < draft.prompts.count {
            enrollment = .recording(EnrollmentProgress(index: enrollmentSubmitted, total: draft.prompts.count, prompt: draft.prompts[enrollmentSubmitted], levels: levels))
        } else {
            enrollment = .preparing
        }
        let generation = enrollmentGeneration
        let previous = enrollmentChain
        enrollmentChain = Task { [weak self] in
            await previous?.value
            await self?.embedEnrollment(samples, generation: generation)
        }
    }

    private func embedEnrollment(_ samples: [Float], generation: Int) async {
        guard generation == enrollmentGeneration else { return }
        let embedding: [Float]
        do {
            embedding = try await embedder.embedding(samples: samples, sampleRate: CamPlusSpeakerEmbedder.sampleRate)
        } catch {
            if generation == enrollmentGeneration { finishEnrollment(.failed(.model)) }
            return
        }
        guard generation == enrollmentGeneration, var draft = enrollmentDraft else { return }
        draft.add(embedding)
        enrollmentDraft = draft
        guard draft.isComplete else { return }
        guard let made = draft.voiceprint(model: embedder.model, at: Date()) else {
            finishEnrollment(.failed(.model))
            return
        }
        do {
            try voiceprints.save(made)
            use(made)
            finishEnrollment(.idle)
        } catch {
            finishEnrollment(.failed(.save))
        }
    }

    private func finishEnrollment(_ state: EnrollmentState) {
        resetEnrollmentWork()
        enrollmentDraft = nil
        enrollment = state
        if microphoneForEnrollmentOnly { closeMicrophone() }
    }

    private func ownerScore(_ samples: [Float]) async -> Int? {
        guard let voiceprint else { return nil }
        guard let embedding = try? await embedder.embedding(samples: samples, sampleRate: CamPlusSpeakerEmbedder.sampleRate) else { return nil }
        return voiceprint.score(embedding, model: embedder.model)
    }

    private func upload(_ heard: HeardUtterance) async {
        unsent.append(SpeechUtteranceUpload(heard, textLimit: nil))
        let batch = unsent
        do {
            let result = try await api.upload(heard: batch)
            unsent.removeAll { result.outcomes[$0.id] != nil }
            let now = Date()
            switch result.refusal {
            case .dailyAudioLimit:
                let resumesAt = (try? await api.listeningLimits())?.audio?.resetsAt ?? now
                apply(session.handle(.audioLimitReached(at: now, resumesAt: resumesAt)), at: now)
            case let .some(reason):
                apply(session.handle(.serverRefused(reason, at: now, resumesAt: nil)), at: now)
            case .none:
                break
            }
        } catch {
            return
        }
    }

    private func schedulePeriodicWork() {
        UIDevice.current.isBatteryMonitoringEnabled = true
        tasks.append(Task { [weak self] in
            while !Task.isCancelled {
                await self?.checkPower()
                try? await Task.sleep(for: Self.powerEvery)
            }
        })
        tasks.append(Task { [weak self] in
            while !Task.isCancelled {
                await self?.syncUsage()
                try? await Task.sleep(for: Self.usageEvery)
            }
        })
    }

    private func checkPower() {
        let device = UIDevice.current
        let level: Double? = device.batteryLevel < 0 ? nil : Double(device.batteryLevel)
        let charging = device.batteryState == .charging || device.batteryState == .full
        let hot = [.serious, .critical].contains(ProcessInfo.processInfo.thermalState)
        let now = Date()
        meter.sample(level: level, charging: charging, listening: session.isCapturing, day: Self.day(now))
        let spent = limits?.batterySpent(usedPercent: meter.usedPercent) ?? false
        apply(session.handle(.power(batteryPercent: level.map { Int(($0 * 100).rounded()) }, charging: charging, hot: hot, budgetSpent: spent)), at: now)
    }

    private func syncUsage() async {
        try? await api.reportListeningBattery(usedPercent: meter.usedPercent)
        guard let fetched = try? await api.listeningLimits() else { return }
        limits = fetched
        if fetched.audioSpent {
            let now = Date()
            apply(session.handle(.audioLimitReached(at: now, resumesAt: fetched.audio?.resetsAt ?? now)), at: now)
        }
    }
    #endif
}
