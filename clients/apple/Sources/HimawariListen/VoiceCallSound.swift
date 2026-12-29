#if os(iOS)
@preconcurrency import AVFoundation
import Foundation
import HimawariCore
import HimawariListenEngine
import Synchronization

final class VoiceCallSound: VoiceCallSpeaker, @unchecked Sendable {
    private struct Rig {
        let engine: AVAudioEngine
        let player: AVAudioPlayerNode
        let ring: SoundRing
        let rate: Double
        let channels: UInt32
        let hearsItself: Bool
    }

    private enum Capture: String {
        case processed
        case direct
    }

    private static let readEveryMs = 20
    private static let ringSeconds = 2.0
    private static let playingCheck = Duration.milliseconds(40)
    private static let secondTry = DispatchTimeInterval.milliseconds(600)

    private let session = AVAudioSession.sharedInstance()
    private let queue = DispatchQueue(label: "himawari.voice-call.sound", qos: .userInteractive)
    private let speakerFormat = AVAudioFormat(standardFormatWithSampleRate: Double(VoicePCM.speakerRate), channels: 1)
    private let onMicrophone: @Sendable (_ samples: [Float], _ rate: Double) -> Void
    private let tell: @Sendable (VoiceGearNews) -> Void
    private let condition: @Sendable (String) -> Void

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
    private var capture = VoiceCallSound.firstCapture
    private var watch = MicrophoneWatch()
    private var restarts = 0

    init(onMicrophone: @escaping @Sendable (_ samples: [Float], _ rate: Double) -> Void, tell: @escaping @Sendable (VoiceGearNews) -> Void, condition: @escaping @Sendable (String) -> Void) {
        self.onMicrophone = onMicrophone
        self.tell = tell
        self.condition = condition
    }

    func start() async throws {
        try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, Error>) in
            queue.async { [self] in
                do {
                    open = true
                    observe()
                    try build()
                    read()
                    done.resume()
                } catch {
                    done.resume(throwing: error)
                }
            }
        }
    }

    func close() async {
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            queue.async { [self] in
                open = false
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
        queue.async { [self] in lock.withLock { playback.begin(reply: reply) } }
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
            if !rig.player.isPlaying { rig.player.play() }
        }
    }

    func stop() -> Int {
        queue.sync {
            let playedMs = lock.withLock {
                saidLevels = []
                return playback.stop()
            }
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

    private func build() throws {
        takeDown()
        try session.setCategory(.playAndRecord, mode: capture == .processed ? .videoChat : .default, options: [.allowBluetoothHFP, .defaultToSpeaker])
        if capture == .direct, session.isEchoCancelledInputAvailable { try? session.setPrefersEchoCancelledInput(true) }
        try? session.setPreferredIOBufferDuration(Double(Self.readEveryMs) / 1000)
        try? session.setAllowHapticsAndSystemSoundsDuringRecording(true)
        try session.setActive(true, options: [])
        let engine = AVAudioEngine()
        let microphone = engine.inputNode
        if capture == .processed { try microphone.setVoiceProcessingEnabled(true) }
        let offered = microphone.outputFormat(forBus: 0)
        let heard = capture == .processed ? AVAudioFormat(standardFormatWithSampleRate: offered.sampleRate, channels: 1) : offered
        guard let speakerFormat, let heard, heard.sampleRate > 0, heard.channelCount > 0, heard.commonFormat == .pcmFormatFloat32, !heard.isInterleaved || heard.channelCount == 1 else {
            throw VoiceCallProblem.microphoneFailed
        }
        let ring = SoundRing(capacity: Int(heard.sampleRate * Self.ringSeconds))
        let sink = Self.sink(into: ring)
        let player = AVAudioPlayerNode()
        engine.attach(sink)
        engine.attach(player)
        engine.connect(microphone, to: sink, format: heard)
        engine.connect(player, to: engine.mainMixerNode, format: speakerFormat)
        engine.prepare()
        try engine.start()
        rig = Rig(engine: engine, player: player, ring: ring, rate: heard.sampleRate, channels: offered.channelCount, hearsItself: capture == .direct && !session.isEchoCancelledInputEnabled && speaksAloud)
    }

    private static var firstCapture: Capture {
        #if targetEnvironment(simulator)
        .direct
        #else
        workingCapture.withLock { $0 }
        #endif
    }

    private static let workingCapture = Mutex(Capture.processed)

    private var speaksAloud: Bool {
        session.currentRoute.outputs.contains { $0.portType == .builtInSpeaker }
    }

    private func listen(to samples: [Float]) {
        guard let finding = watch.read(samples, passedMs: Self.readEveryMs, muted: ownerMuted || interrupted) else { return }
        let how = [capture.rawValue, rig.map { "\(Int($0.rate))-\($0.channels)" } ?? "none", finding == .hears ? "heard" : "silent", "\(restarts)"].joined(separator: "-")
        condition(how)
        switch finding {
        case .hears:
            Self.workingCapture.withLock { $0 = capture }
            tell(.deaf(false))
        case .silent where capture == .processed:
            capture = .direct
            watch = MicrophoneWatch()
            rebuild()
        case .silent:
            tell(.deaf(true))
            watch = MicrophoneWatch(patienceMs: .max)
        }
    }

    private func takeDown() {
        lock.withLock {
            _ = playback.stop()
            heardLevels = []
            saidLevels = []
        }
        guard let rig else { return }
        rig.player.stop()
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
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now(), repeating: .milliseconds(Self.readEveryMs), leeway: .milliseconds(2))
        timer.setEventHandler { [weak self] in self?.readMicrophone() }
        timer.activate()
        reading = timer
    }

    private func readMicrophone() {
        let heard = rig?.ring.takeAll() ?? []
        listen(to: heard)
        guard let rig, !heard.isEmpty else { return }
        let silenced = ownerMuted || interrupted || (rig.hearsItself && lock.withLock { playback.isPlaying })
        lock.withLock { heardLevels = silenced ? [] : VoiceLevel.lastFour(heardLevels + [Self.level(of: heard)]) }
        onMicrophone(silenced ? [Float](repeating: 0, count: heard.count) : heard, rig.rate)
    }

    private func observe() {
        let center = NotificationCenter.default
        observers = [
            center.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: nil) { [weak self] note in
                guard let kind = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init(rawValue:)) else { return }
                let options = (note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt).map(AVAudioSession.InterruptionOptions.init(rawValue:)) ?? []
                self?.later { $0.interruption(began: kind == .began, resumes: options.contains(.shouldResume)) }
            },
            center.addObserver(forName: .AVAudioEngineConfigurationChange, object: nil, queue: nil) { [weak self] _ in
                self?.later { $0.engineChanged() }
            },
            center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: session, queue: nil) { [weak self] _ in
                self?.later { $0.rebuild() }
            },
            center.addObserver(forName: AVAudioApplication.inputMuteStateChangeNotification, object: nil, queue: nil) { [weak self] note in
                guard let muted = note.userInfo?[AVAudioApplication.muteStateKey] as? Bool else { return }
                self?.later { $0.mutedElsewhere(muted) }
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
        } else if resumes, interrupted {
            interrupted = false
            rebuild()
            tell(.muted(ownerMuted))
        }
    }

    private func engineChanged() {
        guard !interrupted, let rig, !rig.engine.isRunning else { return }
        restarts += 1
        if rig.engine.inputNode.outputFormat(forBus: 0).sampleRate == rig.rate {
            rig.engine.prepare()
            if (try? rig.engine.start()) != nil, rig.engine.isRunning { return }
        }
        rebuild()
    }

    private func mutedElsewhere(_ muted: Bool) {
        guard muted != ownerMuted else { return }
        ownerMuted = muted
        if !muted { bringBack() }
        tell(.muted(muted))
    }

    private func bringBack() {
        guard interrupted || rig?.engine.isRunning != true else { return }
        do {
            try build()
            interrupted = false
        } catch {
            takeDown()
            interrupted = true
            tell(.muted(true))
        }
    }

    private func rebuild(again: Bool = true) {
        do {
            try build()
        } catch {
            takeDown()
            guard again else {
                tell(.lost)
                return
            }
            queue.asyncAfter(deadline: .now() + Self.secondTry) { [weak self] in
                guard let self, open, rig == nil else { return }
                rebuild(again: false)
            }
        }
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
