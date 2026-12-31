@preconcurrency import AVFoundation
import Foundation
import HimawariCore

public final class PhoneCallAudio: PhoneLiveGear, @unchecked Sendable {
    public enum Problem: Error {
        case microphoneDenied
        case microphoneFailed
    }

    private struct Rig {
        let engine: AVAudioEngine
        let players: [PhoneLiveEvent.Voice: AVAudioPlayerNode]
        let hears: Bool
        let ownsSession: Bool
    }

    private static let rate = 16_000.0
    private static let headStart = AVAudioFrameCount(1_600)
    private static let tapFrames = AVAudioFrameCount(1_024)

    private let queue = DispatchQueue(label: "himawari.phone-call.sound", qos: .userInteractive)
    private let heard = AVAudioFormat(standardFormatWithSampleRate: PhoneCallAudio.rate, channels: 1)
    private let makeRoom: @MainActor @Sendable () async -> Void
    private let giveRoomBack: @MainActor @Sendable () async -> Void
    private var rig: Rig?
    private var waiting: [PhoneLiveEvent.Voice: Int] = [:]
    private var captured: (@Sendable (Data) -> Void)?
    private var observers: [NSObjectProtocol] = []
    private var closed = false

    public init(
        makeRoom: @escaping @MainActor @Sendable () async -> Void,
        giveRoomBack: @escaping @MainActor @Sendable () async -> Void
    ) {
        self.makeRoom = makeRoom
        self.giveRoomBack = giveRoomBack
        observe()
    }

    deinit {
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
    }

    public func play(_ voice: PhoneLiveEvent.Voice, _ sound: Data) {
        queue.async { [self] in
            guard !closed, let heard, let buffer = PhoneCallSamples.buffer(sound, format: heard) else { return }
            if rig?.engine.isRunning != true { try? build(hears: captured != nil) }
            guard let player = rig?.players[voice] else { return }
            if waiting[voice, default: 0] == 0, let silence = PhoneCallSamples.silence(Self.headStart, format: heard) {
                player.scheduleBuffer(silence, completionHandler: nil)
            }
            waiting[voice, default: 0] += 1
            player.scheduleBuffer(buffer) { [weak self] in
                guard let self else { return }
                queue.async { self.waiting[voice] = max(0, self.waiting[voice, default: 0] - 1) }
            }
            if !player.isPlaying { player.play() }
        }
    }

    public func hush() {
        queue.async { [self] in rig?.players[.himawari]?.stop() }
    }

    public func openMicrophone(_ captured: @escaping @Sendable (Data) -> Void) async throws {
        guard await Self.mayListen() else { throw Problem.microphoneDenied }
        await makeRoom()
        do {
            try await onQueue { [self] in
                self.captured = captured
                try build(hears: true)
            }
        } catch {
            await closeMicrophone()
            throw Problem.microphoneFailed
        }
    }

    public func closeMicrophone() async {
        let wasOpen = await withCheckedContinuation { (done: CheckedContinuation<Bool, Never>) in
            queue.async { [self] in
                let wasOpen = captured != nil
                captured = nil
                if wasOpen { takeDown() }
                done.resume(returning: wasOpen)
            }
        }
        if wasOpen { await giveRoomBack() }
    }

    public func close() async {
        await closeMicrophone()
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            queue.async { [self] in
                closed = true
                takeDown()
                done.resume()
            }
        }
    }

    private func onQueue(_ work: @escaping @Sendable () throws -> Void) async throws {
        try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, Error>) in
            queue.async { done.resume(with: Result(catching: work)) }
        }
    }

    private static func mayListen() async -> Bool {
        #if os(iOS)
        await AVAudioApplication.requestRecordPermission()
        #else
        await AVCaptureDevice.requestAccess(for: .audio)
        #endif
    }

    private func build(hears: Bool) throws {
        takeDown()
        var ownsSession = true
        #if os(iOS)
        let session = AVAudioSession.sharedInstance()
        if hears {
            try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetoothHFP, .defaultToSpeaker])
        } else if session.category == .playAndRecord {
            ownsSession = false
        } else {
            try session.setCategory(.playback, mode: .spokenAudio, options: [.duckOthers])
        }
        try? session.setAllowHapticsAndSystemSoundsDuringRecording(true)
        try session.setActive(true, options: [])
        #endif
        let engine = AVAudioEngine()
        if hears { try listen(engine) }
        guard let heard else { throw Problem.microphoneFailed }
        var players: [PhoneLiveEvent.Voice: AVAudioPlayerNode] = [:]
        for voice in [PhoneLiveEvent.Voice.shop, .himawari] {
            let player = AVAudioPlayerNode()
            engine.attach(player)
            engine.connect(player, to: engine.mainMixerNode, format: heard)
            players[voice] = player
        }
        engine.prepare()
        try engine.start()
        rig = Rig(engine: engine, players: players, hears: hears, ownsSession: ownsSession)
    }

    private func listen(_ engine: AVAudioEngine) throws {
        let microphone = engine.inputNode
        #if !targetEnvironment(simulator)
        try microphone.setVoiceProcessingEnabled(true)
        #endif
        let format = microphone.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0, let captured else { throw Problem.microphoneFailed }
        let packer = PhoneMicrophonePacker()
        microphone.installTap(onBus: 0, bufferSize: Self.tapFrames, format: format) { buffer, _ in
            let sound = packer.pack(buffer)
            if !sound.isEmpty { captured(sound) }
        }
    }

    private func takeDown() {
        waiting = [:]
        guard let rig else { return }
        if rig.hears { rig.engine.inputNode.removeTap(onBus: 0) }
        for player in rig.players.values { player.stop() }
        rig.engine.stop()
        self.rig = nil
        #if os(iOS)
        if rig.ownsSession { try? AVAudioSession.sharedInstance().setActive(false, options: [.notifyOthersOnDeactivation]) }
        #endif
    }

    private func observe() {
        observers = [
            NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: nil, queue: nil) { [weak self] _ in
                guard let self else { return }
                queue.async {
                    guard !self.closed, let rig = self.rig, !rig.engine.isRunning else { return }
                    try? self.build(hears: self.captured != nil)
                }
            },
        ]
    }
}

enum PhoneCallSamples {
    static func buffer(_ sound: Data, format: AVAudioFormat) -> AVAudioPCMBuffer? {
        let count = sound.count / MemoryLayout<Int16>.size
        guard count > 0, let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count)), let channel = buffer.floatChannelData?[0] else { return nil }
        buffer.frameLength = AVAudioFrameCount(count)
        sound.withUnsafeBytes { bytes in
            for index in 0..<count {
                let sample = Int16(littleEndian: bytes.loadUnaligned(fromByteOffset: index * MemoryLayout<Int16>.size, as: Int16.self))
                channel[index] = Float(sample) / Float(Int16.max)
            }
        }
        return buffer
    }

    static func silence(_ frames: AVAudioFrameCount, format: AVAudioFormat) -> AVAudioPCMBuffer? {
        guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames), let channel = buffer.floatChannelData?[0] else { return nil }
        buffer.frameLength = frames
        channel.update(repeating: 0, count: Int(frames))
        return buffer
    }
}

private final class PhoneMicrophonePacker: @unchecked Sendable {
    private let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true)
    private var converter: AVAudioConverter?

    func pack(_ heard: AVAudioPCMBuffer) -> Data {
        guard let format else { return Data() }
        if converter?.inputFormat != heard.format { converter = AVAudioConverter(from: heard.format, to: format) }
        let room = AVAudioFrameCount(Double(heard.frameLength) * format.sampleRate / heard.format.sampleRate) + 64
        guard let converter, let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: room) else { return Data() }
        nonisolated(unsafe) var supplied = false
        nonisolated(unsafe) let input = heard
        var problem: NSError?
        converter.convert(to: output, error: &problem) { _, status in
            guard !supplied else {
                status.pointee = .noDataNow
                return nil
            }
            supplied = true
            status.pointee = .haveData
            return input
        }
        guard problem == nil, let packed = output.int16ChannelData?[0] else { return Data() }
        return Data(bytes: packed, count: Int(output.frameLength) * MemoryLayout<Int16>.size)
    }
}
