#if os(iOS)
@preconcurrency import AVFoundation
import Foundation
import HimawariCore
import HimawariListenEngine

public final class VoiceCallAudio: VoiceCallGear, @unchecked Sendable {
    public let captured: AsyncStream<VoiceCaptured>
    public let news: AsyncStream<VoiceGearNews>
    private let sound: VoiceCallSound
    private let transcript: VoiceCallTranscript
    private let locale: Locale
    private let makeRoom: @MainActor @Sendable () async -> Void
    private let giveRoomBack: @MainActor @Sendable () async -> Void

    public init(
        locale: Locale = Locale(identifier: Locale.preferredLanguages.first ?? "zh-Hans"),
        makeRoom: @escaping @MainActor @Sendable () async -> Void,
        giveRoomBack: @escaping @MainActor @Sendable () async -> Void
    ) {
        self.locale = locale
        self.makeRoom = makeRoom
        self.giveRoomBack = giveRoomBack
        let (captured, capture) = AsyncStream.makeStream(of: VoiceCaptured.self)
        let (news, tell) = AsyncStream.makeStream(of: VoiceGearNews.self)
        self.captured = captured
        self.news = news
        let transcript = VoiceCallTranscript { capture.yield($0) }
        let packer = VoiceMicrophonePacker()
        self.transcript = transcript
        sound = VoiceCallSound(
            onMicrophone: { samples, rate in
                let packed = packer.pack(samples, rate: rate)
                if !packed.isEmpty { capture.yield(.sound(packed)) }
                transcript.take(samples, rate: rate)
            },
            tell: { tell.yield($0) }
        )
    }

    public var speaker: VoiceCallSpeaker { sound }

    public func mayListen() async -> Bool { await AVAudioApplication.requestRecordPermission() }

    public func open() async throws {
        await makeRoom()
        transcript.start(locale: locale)
        do {
            try await sound.start()
        } catch {
            throw VoiceCallProblem.microphoneFailed
        }
    }

    public func settle(throughMs: Int) { transcript.settle(throughMs: throughMs) }

    public func mute(_ muted: Bool) { sound.mute(muted) }

    public func levels() -> [Double] { sound.levels() }

    public func close() async {
        await sound.close()
        await giveRoomBack()
    }

    public func finishWords() async { await transcript.finish() }
}

private final class VoiceMicrophonePacker: @unchecked Sendable {
    private let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: Double(VoicePCM.microphoneRate), channels: 1, interleaved: true)
    private var converter: AVAudioConverter?

    func pack(_ samples: [Float], rate: Double) -> Data {
        guard let format, let heard = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1), let input = AVAudioPCMBuffer.holding(samples, format: heard) else { return Data() }
        if converter?.inputFormat != heard { converter = AVAudioConverter(from: heard, to: format) }
        let room = AVAudioFrameCount(Double(samples.count) * format.sampleRate / rate) + 64
        guard let converter, let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: room) else { return Data() }
        nonisolated(unsafe) var supplied = false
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
#endif
