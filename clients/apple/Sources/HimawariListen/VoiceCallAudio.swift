#if os(iOS)
@preconcurrency import AVFoundation
import Foundation
import HimawariCore
import HimawariListenEngine

public final class VoiceCallAudio: VoiceCallGear, @unchecked Sendable {
    public let captured: AsyncStream<VoiceCaptured>
    public let news: AsyncStream<VoiceGearNews>
    public let speech: VoiceSpeech = PhoneVoice()
    private let sound: VoiceCallSound
    private let transcript: VoiceCallTranscript
    private let ear: VoiceOwnerEar?
    private let locale: Locale
    private let makeRoom: @MainActor @Sendable () async -> Void
    private let giveRoomBack: @MainActor @Sendable () async -> Void

    public init(
        locale: Locale = Locale(identifier: Locale.preferredLanguages.first ?? "zh-Hans"),
        likeness: VoiceOwnerEar.Likeness? = nil,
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
        let condition = ConditionReport { capture.yield(.condition($0)) }
        let words = VoiceWordsReport { told in condition.change { $0.words = VoiceGearCondition.plain(told) } }
        let transcript = VoiceCallTranscript(condition: { words.dictation($0) })
        let ear = likeness.map { likeness in
            VoiceOwnerEar(likeness: likeness, tell: { capture.yield($0) }, endWords: { [weak transcript] in transcript?.endWords(throughMs: $0) }, countOthers: { words.others($0) })
        }
        if ear != nil { words.others(0) }
        transcript.tell = { captured in
            if let ear, case let .heard(piece) = captured { ear.heard(piece) } else { capture.yield(captured) }
        }
        self.ear = ear
        let packer = VoiceMicrophonePacker()
        self.transcript = transcript
        sound = VoiceCallSound(
            onMicrophone: { samples, rate in
                let packed = packer.pack(samples, rate: rate)
                if !packed.isEmpty {
                    if let ear { ear.hear(packed) } else { capture.yield(.sound(packed)) }
                }
                transcript.take(samples, rate: rate)
            },
            tell: { tell.yield($0) },
            condition: { microphone in condition.change { $0.microphone = VoiceGearCondition.plain(microphone) } }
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
            throw error as? VoiceCallProblem ?? .microphoneFailed
        }
    }

    public func settle(throughMs: Int) { transcript.settle(throughMs: throughMs) }

    public func mute(_ muted: Bool) { sound.mute(muted) }

    public func levels() -> [Double] { sound.levels() }

    public func ring(_ sound: Data) async { await self.sound.ring(sound) }

    public func close() async {
        await sound.close()
        await giveRoomBack()
    }

    public func finishWords() async {
        ear?.finish()
        await transcript.finish()
    }
}

private final class ConditionReport: @unchecked Sendable {
    private let lock = NSLock()
    private let tell: @Sendable (VoiceGearCondition) -> Void
    private var now = VoiceGearCondition()

    init(tell: @escaping @Sendable (VoiceGearCondition) -> Void) {
        self.tell = tell
    }

    func change(_ edit: (inout VoiceGearCondition) -> Void) {
        lock.withLock {
            let before = now
            edit(&now)
            if now != before { tell(now) }
        }
    }
}

private final class VoiceWordsReport: @unchecked Sendable {
    private let lock = NSLock()
    private let tell: @Sendable (String) -> Void
    private var dictation = "preparing"
    private var others: Int?

    init(tell: @escaping @Sendable (String) -> Void) {
        self.tell = tell
    }

    func dictation(_ state: String) { change { dictation = state } }

    func others(_ count: Int) { change { others = count } }

    private func change(_ edit: () -> Void) {
        lock.withLock {
            edit()
            tell(others.map { "\(dictation)-others-\($0)" } ?? dictation)
        }
    }
}

private final class VoiceMicrophonePacker: @unchecked Sendable {
    private let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: Double(VoicePCM.microphoneRate), channels: 1, interleaved: true)
    private var converter: AVAudioConverter?

    func pack(_ samples: [Float], rate: Double) -> Data {
        guard let format, let heard = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1), let input = AVAudioPCMBuffer.holding(samples, format: heard) else { return Data() }
        if converter?.inputFormat != heard { converter = AVAudioConverter(from: heard, to: format) }
        guard let converter else { return Data() }
        return converter.packed(input, format: format)
    }
}
#endif
