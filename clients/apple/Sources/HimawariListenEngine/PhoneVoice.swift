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
    private let synthesizer = AVSpeechSynthesizer()
    private let loader = AVSpeechSynthesizer()
    private let chosen: Task<String?, Never>

    package init(language: String = Locale.preferredLanguages.first ?? Locale.current.identifier) {
        #if os(iOS)
        synthesizer.usesApplicationAudioSession = true
        loader.usesApplicationAudioSession = true
        #endif
        chosen = Task.detached(priority: .userInitiated) { [loader] in
            let voice = HimawariVoice.chosen(language: language)
            let loadsTheVoice = AVSpeechUtterance(string: Self.shortest)
            loadsTheVoice.voice = voice
            loader.write(loadsTheVoice) { _ in }
            return voice?.identifier
        }
    }

    package func sound(saying sentence: String) -> AsyncStream<Data> {
        let (sounds, arrive) = AsyncStream.makeStream(of: Data.self)
        let speaking = Task { [self] in
            let voice = await chosen.value.flatMap { AVSpeechSynthesisVoice(identifier: $0) }
            guard !Task.isCancelled else { return arrive.finish() }
            let utterance = AVSpeechUtterance(string: sentence)
            utterance.voice = voice
            utterance.prefersAssistiveTechnologySettings = false
            let speaker = SoundTurner()
            synthesizer.write(utterance) { made in
                guard let made = made as? AVAudioPCMBuffer, made.frameLength > 0 else {
                    arrive.finish()
                    return
                }
                let sound = speaker.turn(made)
                if !sound.isEmpty { arrive.yield(sound) }
            }
        }
        arrive.onTermination = { [self] ending in
            speaking.cancel()
            if case .cancelled = ending { synthesizer.stopSpeaking(at: .immediate) }
        }
        return sounds
    }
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
