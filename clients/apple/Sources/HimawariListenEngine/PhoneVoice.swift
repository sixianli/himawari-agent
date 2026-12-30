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

package final class PhoneVoice: VoiceSpeech, @unchecked Sendable {
    private static let shortest = "好"
    private let loader = SentenceReader()
    private let chosen: Task<String?, Never>

    package init(language: String = Locale.preferredLanguages.first ?? Locale.current.identifier) {
        chosen = Task.detached(priority: .userInitiated) { [loader] in
            let voice = HimawariVoice.chosen(language: language)
            loader.start(Self.shortest, voice: voice) { _ in }
            return voice?.identifier
        }
    }

    package func sound(saying sentence: String) -> AsyncStream<Data> {
        let (sounds, arrive) = AsyncStream.makeStream(of: Data.self)
        let reading = Task { [chosen] in
            let voice = await chosen.value.flatMap { AVSpeechSynthesisVoice(identifier: $0) }
            let turner = SoundTurner()
            if !Task.isCancelled {
                await SentenceReader().read(sentence, voice: voice) { made in
                    let sound = turner.turn(made)
                    if !sound.isEmpty { arrive.yield(sound) }
                }
            }
            arrive.finish()
        }
        arrive.onTermination = { _ in reading.cancel() }
        return sounds
    }
}

package final class SentenceReader: NSObject, AVSpeechSynthesizerDelegate, @unchecked Sendable {
    private let synthesizer = AVSpeechSynthesizer()
    private let (untilTheEnd, end) = AsyncStream.makeStream(of: Void.self)

    package override init() {
        super.init()
        #if os(iOS)
        synthesizer.usesApplicationAudioSession = true
        #endif
        synthesizer.delegate = self
    }

    package func start(_ sentence: String, voice: AVSpeechSynthesisVoice?, hear: @escaping @Sendable (AVAudioPCMBuffer) -> Void) {
        let utterance = AVSpeechUtterance(string: sentence)
        utterance.voice = voice
        utterance.prefersAssistiveTechnologySettings = false
        synthesizer.write(utterance) { made in
            if let made = made as? AVAudioPCMBuffer, made.frameLength > 0 { hear(made) }
        }
    }

    package func read(_ sentence: String, voice: AVSpeechSynthesisVoice?, hear: @escaping @Sendable (AVAudioPCMBuffer) -> Void) async {
        start(sentence, voice: voice, hear: hear)
        for await _ in untilTheEnd {}
        if Task.isCancelled { synthesizer.stopSpeaking(at: .immediate) }
    }

    package func speechSynthesizer(_: AVSpeechSynthesizer, didFinish _: AVSpeechUtterance) { end.finish() }

    package func speechSynthesizer(_: AVSpeechSynthesizer, didCancel _: AVSpeechUtterance) { end.finish() }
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
