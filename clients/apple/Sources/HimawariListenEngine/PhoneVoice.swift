#if os(iOS) || os(macOS)
@preconcurrency import AVFoundation
import Foundation
import HimawariCore

package enum HimawariVoice {
    package static func chosen(language: String = Locale.preferredLanguages.first ?? Locale.current.identifier) -> AVSpeechSynthesisVoice? {
        let usual = AVSpeechSynthesisVoice(language: language)
        let installed = AVSpeechSynthesisVoice.speechVoices().filter { !$0.voiceTraits.contains(.isNoveltyVoice) && !$0.voiceTraits.contains(.isPersonalVoice) }
        let best = PhoneVoiceChoice.best(
            for: language,
            usual: usual?.identifier,
            among: installed.map { InstalledVoice(id: $0.identifier, language: $0.language, quality: $0.quality.rawValue) }
        )
        return best.flatMap { best in installed.first { $0.identifier == best.id } } ?? usual
    }
}

package final class PhoneVoice: VoiceSpeech, Sendable {
    private let readers: ReadersAtHand

    package init(language: String = Locale.preferredLanguages.first ?? Locale.current.identifier) {
        readers = ReadersAtHand(language: language)
    }

    package func sound(saying sentence: String) -> AsyncStream<Data> {
        let (sounds, arrive) = AsyncStream.makeStream(of: Data.self)
        let reading = Task { [readers] in
            let reader = await readers.take()
            let turner = SoundTurner()
            let whole = await reader.read(sentence) { made in
                let sound = turner.turn(made)
                if !sound.isEmpty { arrive.yield(sound) }
            }
            await readers.giveBack(whole ? reader : nil)
            arrive.finish()
        }
        arrive.onTermination = { _ in reading.cancel() }
        return sounds
    }
}

private actor ReadersAtHand {
    private static let shortest = "好"
    private let voice: Task<String?, Never>
    private var next: Task<SentenceReader, Never>?

    init(language: String) {
        let voice = Task.detached(priority: .userInitiated) { HimawariVoice.chosen(language: language)?.identifier }
        self.voice = voice
        next = Self.warmedUp(voice)
    }

    func take() async -> SentenceReader {
        let reader = next ?? Self.warmedUp(voice)
        next = nil
        return await reader.value
    }

    func giveBack(_ reader: SentenceReader?) {
        next = reader.map { reader in Task { reader } } ?? Self.warmedUp(voice)
    }

    private static func warmedUp(_ voice: Task<String?, Never>) -> Task<SentenceReader, Never> {
        Task.detached(priority: .userInitiated) {
            let reader = SentenceReader(voice: await voice.value)
            _ = await reader.read(shortest) { _ in }
            return reader
        }
    }
}

package final class SentenceReader: NSObject, AVSpeechSynthesizerDelegate, @unchecked Sendable {
    private let synthesizer = AVSpeechSynthesizer()
    private let voice: String?
    private let lock = NSLock()
    private var end: AsyncStream<Void>.Continuation?

    package init(voice: String?) {
        self.voice = voice
        super.init()
        #if os(iOS)
        synthesizer.usesApplicationAudioSession = true
        #endif
        synthesizer.delegate = self
    }

    package func read(_ sentence: String, hear: @escaping @Sendable (AVAudioPCMBuffer) -> Void) async -> Bool {
        guard !Task.isCancelled else { return true }
        let utterance = AVSpeechUtterance(string: sentence)
        utterance.voice = voice.flatMap { AVSpeechSynthesisVoice(identifier: $0) }
        utterance.prefersAssistiveTechnologySettings = false
        let (untilTheEnd, end) = AsyncStream.makeStream(of: Void.self)
        lock.withLock { self.end = end }
        synthesizer.write(utterance) { made in
            if let made = made as? AVAudioPCMBuffer, made.frameLength > 0 { hear(made) }
        }
        for await _ in untilTheEnd {}
        guard Task.isCancelled else { return true }
        synthesizer.stopSpeaking(at: .immediate)
        return false
    }

    package func speechSynthesizer(_: AVSpeechSynthesizer, didFinish _: AVSpeechUtterance) { finish() }

    package func speechSynthesizer(_: AVSpeechSynthesizer, didCancel _: AVSpeechUtterance) { finish() }

    private func finish() { lock.withLock { end?.finish() } }
}

private final class SoundTurner: @unchecked Sendable {
    private let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: Double(VoicePCM.speakerRate), channels: 1, interleaved: true)
    private var converter: AVAudioConverter?

    func turn(_ made: AVAudioPCMBuffer) -> Data {
        guard let format else { return Data() }
        if converter?.inputFormat != made.format { converter = AVAudioConverter(from: made.format, to: format) }
        guard let converter else { return Data() }
        return converter.packed(made, format: format)
    }
}
#endif
