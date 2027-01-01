#if os(iOS)
@preconcurrency import AVFoundation
import Foundation
import HimawariCore
import HimawariListenEngine
import Synchronization

protocol VoiceCallHearing: VoiceCallSpeaker {
    func start() async throws
    func close() async
    func mute(_ muted: Bool)
    func levels() -> [Double]
    func ring(_ sound: Data) async
}

protocol StandbyHearing: VoiceCallHearing {
    var route: StandbyRoute { get }
    func talk()
    func rest()
}

struct StandbyRoute: Sendable, Equatable {
    var microphone: StandbyMicrophone = .phone
    var ears = false
    var source: AudioInputRoute = .deviceMicrophone
}

enum StandbySoundNews: Sendable, Equatable {
    case interrupted
    case back
    case route
}

final class VoiceCallSound: StandbyHearing, @unchecked Sendable {
    enum Role: Sendable, Equatable {
        case call
        case standby
    }

    private struct Rig {
        let engine: AVAudioEngine
        let player: AVAudioPlayerNode
        let bell: AVAudioPlayerNode
        let way: MicrophoneCourse.Way
        var intake: Intake?
        var hearsItself = false
    }

    private struct Intake {
        let ring: SoundRing
        let rate: Double
        let channels: UInt32
        let sink: AVAudioSinkNode?
    }

    private static let readEveryMs = 20
    private static let ringSeconds = 2.0
    private static let playingCheck = Duration.milliseconds(40)
    private static let longestTickMs = 200
    private static let longestRingDelayMs = 400
    private static let tapFrames: AVAudioFrameCount = 1024
    private static let restingReadMs = 80
    private static let looksAgainEveryMs = 4_000

    private let session = AVAudioSession.sharedInstance()
    private let queue = DispatchQueue(label: "himawari.voice-call.sound", qos: .userInteractive)
    private let speakerFormat = AVAudioFormat(standardFormatWithSampleRate: Double(VoicePCM.speakerRate), channels: 1)
    private let onMicrophone: @Sendable (_ samples: [Float], _ rate: Double) -> Void
    private let tell: @Sendable (VoiceGearNews) -> Void
    private let condition: @Sendable (String) -> Void
    private let role: Role
    private let happened: @Sendable (StandbySoundNews) -> Void

    private let lock = NSLock()
    private var playback = VoicePlayback(framesPerSecond: VoicePCM.speakerRate)
    private var heardLevels: [Double] = []
    private var saidLevels: [Double] = []

    private var rig: Rig?
    private var reading: DispatchSourceTimer?
    private var observers: [NSObjectProtocol] = []
    private var ownerMuted = false
    private var interrupted = false
    private var open = false
    private var paused = false
    private var course: MicrophoneCourse
    private var talking = false
    private var ducks = false
    private var microphone = StandbyMicrophone.phone
    private var headsets: [String: StandbyMicrophone.Headset] = [:]
    private var sinceLookMs = 0
    private var routed = StandbyRoute()
    private var ticked = DispatchTime.now()
    private var waiting: CheckedContinuation<Void, Error>?
    private var cancelled = false

    init(
        role: Role = .call,
        onMicrophone: @escaping @Sendable (_ samples: [Float], _ rate: Double) -> Void,
        tell: @escaping @Sendable (VoiceGearNews) -> Void,
        condition: @escaping @Sendable (String) -> Void,
        happened: @escaping @Sendable (StandbySoundNews) -> Void = { _ in }
    ) {
        self.role = role
        self.happened = happened
        course = MicrophoneCourse(way: role == .standby ? .direct : Self.firstWay)
        self.onMicrophone = onMicrophone
        self.tell = tell
        self.condition = condition
    }

    func start() async throws {
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, Error>) in
                queue.async { [self] in
                    guard !cancelled else {
                        done.resume(throwing: CancellationError())
                        return
                    }
                    waiting = done
                    open = true
                    observe()
                    if role == .standby { microphone = chooseMicrophone() }
                    follow(.build(course.way))
                    ticked = .now()
                    read()
                }
            }
        } onCancel: {
            queue.async { [self] in
                cancelled = true
                answer(.failure(CancellationError()))
            }
        }
    }

    var route: StandbyRoute { lock.withLock { routed } }

    func talk() {
        queue.async { [self] in
            guard open, !talking else { return }
            talking = true
            try? session.setPreferredIOBufferDuration(Double(Self.readEveryMs) / 1000)
            read()
        }
    }

    func rest() {
        queue.async { [self] in
            guard open, talking else { return }
            talking = false
            quieten()
            rig?.player.stop()
            ownerMuted = false
            try? AVAudioApplication.shared.setInputMuted(false)
            try? session.setPreferredIOBufferDuration(Double(Self.restingReadMs) / 1000)
            duck(false)
            read()
        }
    }

    private func duck(_ ducks: Bool) {
        guard role == .standby, ducks != self.ducks else { return }
        self.ducks = ducks
        try? session.setCategory(.playAndRecord, mode: .default, options: options)
    }

    private func answer(_ outcome: Result<Void, Error>) {
        waiting?.resume(with: outcome)
        waiting = nil
    }

    func ring(_ sound: Data) async {
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            queue.async { [self] in
                guard let rig, rig.engine.isRunning, let speakerFormat, let buffer = Self.buffer(pcm16: sound, format: speakerFormat) else {
                    done.resume()
                    return
                }
                rig.player.stop()
                let heard = Mutex<CheckedContinuation<Void, Never>?>(done)
                let finish: @Sendable () -> Void = { heard.withLock { $0.take() }?.resume() }
                rig.bell.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { _ in finish() }
                rig.bell.play()
                queue.asyncAfter(deadline: .now() + .milliseconds(VoicePCM.milliseconds(sound) + Self.longestRingDelayMs), execute: finish)
            }
        }
    }

    func close() async {
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            queue.async { [self] in
                open = false
                answer(.failure(CancellationError()))
                reading?.cancel()
                reading = nil
                for observer in observers { NotificationCenter.default.removeObserver(observer) }
                observers = []
                takeDown()
                try? AVAudioApplication.shared.setInputMuted(false)
                try? session.setActive(false, options: [.notifyOthersOnDeactivation])
                done.resume()
            }
        }
    }

    func mute(_ muted: Bool) {
        queue.async { [self] in
            ownerMuted = muted
            try? AVAudioApplication.shared.setInputMuted(muted)
            if !muted { bringBack() }
        }
    }

    func levels() -> [Double] {
        lock.withLock { playback.isPlaying ? saidLevels : heardLevels }
    }

    func begin(reply: Int) {
        queue.async { [self] in
            lock.withLock { playback.begin(reply: reply) }
            duck(true)
        }
    }

    func play(_ sound: Data) {
        queue.async { [self] in
            guard let rig, rig.engine.isRunning, let speakerFormat, let buffer = Self.buffer(pcm16: sound, format: speakerFormat) else { return }
            let ticket = lock.withLock { playback.queue(frames: Int(buffer.frameLength)) }
            if ticket.silence > 0, let silence = AVAudioPCMBuffer.holding([Float](repeating: 0, count: ticket.silence), format: speakerFormat) {
                rig.player.scheduleBuffer(silence, completionHandler: nil)
            }
            let level = Self.level(of: buffer)
            rig.player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
                self?.played(ticket, level: level)
            }
            if !rig.player.isPlaying, !paused { rig.player.play() }
        }
    }

    func pause() {
        queue.async { [self] in
            paused = true
            rig?.player.pause()
        }
    }

    func resume() {
        queue.async { [self] in
            guard paused else { return }
            paused = false
            if let rig, rig.engine.isRunning, lock.withLock({ playback.isPlaying }) { rig.player.play() }
        }
    }

    func stop() -> Int {
        queue.sync {
            let playedMs = lock.withLock {
                saidLevels = []
                return playback.stop()
            }
            paused = false
            rig?.player.stop()
            return playedMs
        }
    }

    func finishPlaying(reply: Int) async {
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            queue.async { done.resume() }
        }
        while lock.withLock({ playback.isPlaying(reply: reply) }), !Task.isCancelled {
            try? await Task.sleep(for: Self.playingCheck)
        }
    }

    private func played(_ ticket: VoicePlayback.Ticket, level: Double) {
        lock.withLock {
            playback.finished(ticket)
            saidLevels = playback.isPlaying ? VoiceLevel.lastFour(saidLevels + [level]) : []
        }
    }

    private func build(_ way: MicrophoneCourse.Way) throws {
        takeDown()
        try session.setCategory(.playAndRecord, mode: way == .processed ? .videoChat : .default, options: options)
        if way == .direct, session.isEchoCancelledInputAvailable { try? session.setPrefersEchoCancelledInput(true) }
        try? session.setPreferredIOBufferDuration(Double(readsEveryMs) / 1000)
        try? session.setAllowHapticsAndSystemSoundsDuringRecording(true)
        try session.setActive(true, options: [])
        let engine = AVAudioEngine()
        if way == .processed { try engine.inputNode.setVoiceProcessingEnabled(true) }
        let player = AVAudioPlayerNode()
        let bell = AVAudioPlayerNode()
        engine.attach(player)
        engine.attach(bell)
        rig = Rig(engine: engine, player: player, bell: bell, way: way)
        try connect()
    }

    private var readsEveryMs: Int { role == .standby && !talking ? Self.restingReadMs : Self.readEveryMs }

    private var options: AVAudioSession.CategoryOptions {
        guard role == .standby else { return [.allowBluetoothHFP, .defaultToSpeaker] }
        let headset: AVAudioSession.CategoryOptions = microphone == .headset ? [.allowBluetoothHFP, .bluetoothHighQualityRecording] : [.allowBluetoothA2DP]
        return headset.union([.defaultToSpeaker, .mixWithOthers]).union(ducks ? [.duckOthers] : [])
    }

    private func chooseMicrophone() -> StandbyMicrophone {
        let worn = session.currentRoute.outputs.first { [.bluetoothA2DP, .bluetoothHFP, .bluetoothLE].contains($0.portType) }
        let headset = worn.map { headsets[$0.portName] ?? StandbyMicrophone.Headset(keepsMusicGood: false) }
        return StandbyMicrophone.choose(headset: headset, playsMusic: session.isOtherAudioPlaying)
    }

    private func learnHeadsets() {
        for port in session.availableInputs ?? [] where [.bluetoothHFP, .bluetoothLE].contains(port.portType) {
            let keepsMusicGood = port.bluetoothMicrophoneExtension?.highQualityRecording.isSupported ?? false
            headsets[port.portName] = StandbyMicrophone.Headset(keepsMusicGood: keepsMusicGood)
        }
    }

    private func lookAgain(afterMs passedMs: Int) {
        sinceLookMs += passedMs
        guard role == .standby, !talking, sinceLookMs >= Self.looksAgainEveryMs else { return }
        sinceLookMs = 0
        let better = chooseMicrophone()
        guard better != microphone else { return }
        microphone = better
        startOver()
    }

    private func noteRoute() {
        guard role == .standby else { return }
        let current = session.currentRoute
        let inEars: Set<AVAudioSession.Port> = [.bluetoothA2DP, .bluetoothHFP, .bluetoothLE, .headphones]
        let source = AudioCapture.route(of: current)
        let now = StandbyRoute(
            microphone: source == .deviceMicrophone ? .phone : .headset,
            ears: current.outputs.contains { inEars.contains($0.portType) },
            source: source
        )
        let changed = lock.withLock {
            defer { routed = now }
            return routed != now
        }
        if changed { happened(.route) }
    }

    private func connect() throws {
        guard var rig else { return }
        let engine = rig.engine
        let microphone = engine.inputNode
        if let sink = rig.intake?.sink { engine.detach(sink) }
        if rig.way == .direct { microphone.removeTap(onBus: 0) }
        rig.intake = nil
        self.rig = rig
        let offered = microphone.outputFormat(forBus: 0)
        guard let speakerFormat, offered.sampleRate > 0, offered.channelCount > 0 else { throw VoiceCallProblem.microphoneFailed }
        for source in [rig.player, rig.bell] { engine.connect(source, to: engine.mainMixerNode, format: speakerFormat) }
        let ring = SoundRing(capacity: Int(offered.sampleRate * Self.ringSeconds))
        switch rig.way {
        case .processed:
            guard let mono = AVAudioFormat(standardFormatWithSampleRate: offered.sampleRate, channels: 1) else { throw VoiceCallProblem.microphoneFailed }
            let sink = Self.sink(into: ring)
            engine.attach(sink)
            engine.connect(microphone, to: sink, format: mono)
            rig.intake = Intake(ring: ring, rate: offered.sampleRate, channels: offered.channelCount, sink: sink)
        case .direct:
            guard microphone.inputFormat(forBus: 0).sampleRate == offered.sampleRate else { throw VoiceCallProblem.microphoneFailed }
            Self.tap(microphone, into: ring)
            rig.intake = Intake(ring: ring, rate: offered.sampleRate, channels: offered.channelCount, sink: nil)
        }
        rig.hearsItself = rig.way == .direct && !session.isEchoCancelledInputEnabled && speaksAloud
        self.rig = rig
        engine.prepare()
        try engine.start()
    }

    private static func tap(_ microphone: AVAudioInputNode, into ring: SoundRing) {
        microphone.installTap(onBus: 0, bufferSize: tapFrames, format: nil) { buffer, _ in
            guard let samples = buffer.floatChannelData?[0] else { return }
            ring.write(UnsafeBufferPointer(start: samples, count: Int(buffer.frameLength)))
        }
    }

    private static var firstWay: MicrophoneCourse.Way {
        #if targetEnvironment(simulator)
        .direct
        #else
        workingWay.withLock { $0 }
        #endif
    }

    private static let workingWay = Mutex(MicrophoneCourse.Way.processed)

    private var speaksAloud: Bool {
        session.currentRoute.outputs.contains { $0.portType == .builtInSpeaker }
    }

    private func follow(_ step: MicrophoneCourse.Step?) {
        guard let step else { return }
        switch step {
        case let .build(way):
            do {
                try build(way)
            } catch {
                takeDown()
                follow(course.failed(Self.trouble("build", error)))
            }
        case .restart:
            do {
                quieten()
                try connect()
            } catch {
                takeDown()
                follow(course.failed(Self.trouble("restart", error)))
            }
        case .hears:
            Self.workingWay.withLock { $0 = course.way }
            tellCondition()
            tell(.deaf(false))
            learnHeadsets()
            noteRoute()
            answer(.success(()))
        case .deaf:
            tellCondition()
            if waiting != nil {
                answer(.failure(rig == nil ? VoiceCallProblem.microphoneFailed : VoiceCallProblem.microphoneSilent))
            } else {
                tell(rig?.engine.isRunning == true ? .deaf(true) : .lost)
            }
        }
        if case .build = step { tellCondition() }
    }

    private func tellCondition() {
        let format = rig?.intake.map { "\(Int($0.rate))-\($0.channels)" } ?? "none"
        condition("\(course.report)-\(format)")
    }

    private static func trouble(_ moment: String, _ error: Error) -> String {
        let known = error as NSError
        return "\(moment)-\(known.domain)-\(known.code)"
    }

    private func quieten() {
        paused = false
        lock.withLock {
            _ = playback.stop()
            heardLevels = []
            saidLevels = []
        }
    }

    private func takeDown() {
        quieten()
        guard let rig else { return }
        if rig.way == .direct { rig.engine.inputNode.removeTap(onBus: 0) }
        rig.player.stop()
        rig.bell.stop()
        rig.engine.stop()
        self.rig = nil
    }

    private static func sink(into ring: SoundRing) -> AVAudioSinkNode {
        AVAudioSinkNode { _, frames, list in
            let channel = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: list)).first
            if let samples = channel?.mData?.assumingMemoryBound(to: Float.self) {
                ring.write(UnsafeBufferPointer(start: samples, count: Int(frames)))
            }
            return noErr
        }
    }

    private func read() {
        reading?.cancel()
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now(), repeating: .milliseconds(readsEveryMs), leeway: .milliseconds(talking || role == .call ? 2 : 20))
        timer.setEventHandler { [weak self] in self?.readMicrophone() }
        timer.activate()
        reading = timer
    }

    private func readMicrophone() {
        let now = DispatchTime.now()
        let passedMs = min(Self.longestTickMs, Int((now.uptimeNanoseconds - ticked.uptimeNanoseconds) / 1_000_000))
        ticked = now
        let intake = rig?.intake
        let heard = intake?.ring.takeAll() ?? []
        if let rig, let intake, !heard.isEmpty {
            let silenced = ownerMuted || interrupted || (rig.hearsItself && lock.withLock { playback.isPlaying })
            lock.withLock { heardLevels = silenced ? [] : VoiceLevel.lastFour(heardLevels + [Self.level(of: heard)]) }
            onMicrophone(silenced ? [Float](repeating: 0, count: heard.count) : heard, intake.rate)
        }
        guard !interrupted else { return }
        lookAgain(afterMs: passedMs)
        if ownerMuted { answer(.success(())) }
        follow(course.tick(heard, passedMs: passedMs, muted: ownerMuted, running: rig?.engine.isRunning == true))
    }

    private func observe() {
        let center = NotificationCenter.default
        observers = [
            center.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: nil) { [weak self] note in
                guard let kind = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init(rawValue:)) else { return }
                let options = (note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt).map(AVAudioSession.InterruptionOptions.init(rawValue:)) ?? []
                self?.later { $0.interruption(began: kind == .began, resumes: options.contains(.shouldResume)) }
            },
            center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: session, queue: nil) { [weak self] _ in
                self?.later { $0.startOver() }
            },
            center.addObserver(forName: AVAudioApplication.inputMuteStateChangeNotification, object: nil, queue: nil) { [weak self] note in
                guard let muted = note.userInfo?[AVAudioApplication.muteStateKey] as? Bool else { return }
                self?.later { $0.mutedElsewhere(muted) }
            },
            center.addObserver(forName: AVAudioSession.routeChangeNotification, object: session, queue: nil) { [weak self] _ in
                self?.later { $0.routeChanged() }
            },
        ]
    }

    private func later(_ change: @escaping @Sendable (VoiceCallSound) -> Void) {
        queue.async { [weak self] in
            guard let self, open else { return }
            change(self)
        }
    }

    private func interruption(began: Bool, resumes: Bool) {
        if began {
            interrupted = true
            tell(.muted(true))
            happened(.interrupted)
        } else if resumes || role == .standby, interrupted {
            interrupted = false
            startOver()
            tell(.muted(ownerMuted))
            happened(.back)
        }
    }

    private func routeChanged() {
        noteRoute()
        sinceLookMs = Self.looksAgainEveryMs
    }

    private func startOver() {
        course = MicrophoneCourse(way: course.way)
        follow(.build(course.way))
    }

    private func mutedElsewhere(_ muted: Bool) {
        guard muted != ownerMuted else { return }
        ownerMuted = muted
        if !muted { bringBack() }
        tell(.muted(muted))
    }

    private func bringBack() {
        guard interrupted else { return }
        interrupted = false
        startOver()
    }

    private static func buffer(pcm16: Data, format: AVAudioFormat) -> AVAudioPCMBuffer? {
        AVAudioPCMBuffer.holding(VoicePCM.samples(pcm16), format: format)
    }

    private static func level(of samples: [Float]) -> Double {
        VoiceLevel.share(decibels: VoicePCM.decibels(samples))
    }

    private static func level(of buffer: AVAudioPCMBuffer) -> Double {
        AudioCapture.dbfs(buffer).map(VoiceLevel.share) ?? 0
    }
}
#endif
