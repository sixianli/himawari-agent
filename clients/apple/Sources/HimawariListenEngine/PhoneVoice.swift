#if os(iOS) || os(macOS)
@preconcurrency import AVFoundation
import Foundation
import HimawariCore
import NaturalLanguage

package final class PhoneVoice: VoiceSpeech, @unchecked Sendable {
    private let synthesizer = AVSpeechSynthesizer()
    private let languages: [String]
    private let lock = NSLock()
    private var voices: [String: AVSpeechSynthesisVoice] = [:]

    package init(languages: [String] = Locale.preferredLanguages) {
        self.languages = languages
        #if os(iOS)
        synthesizer.usesApplicationAudioSession = true
        #endif
    }

    package func sound(saying sentence: String) -> AsyncStream<Data> {
        let (sounds, arrive) = AsyncStream.makeStream(of: Data.self)
        let utterance = AVSpeechUtterance(string: sentence)
        utterance.voice = voice(for: sentence)
        utterance.prefersAssistiveTechnologySettings = false
        let speaker = SoundTurner()
        arrive.onTermination = { [synthesizer] ending in
            if case .cancelled = ending { synthesizer.stopSpeaking(at: .immediate) }
        }
        synthesizer.write(utterance) { made in
            guard let made = made as? AVAudioPCMBuffer, made.frameLength > 0 else {
                arrive.finish()
                return
            }
            let sound = speaker.turn(made)
            if !sound.isEmpty { arrive.yield(sound) }
        }
        return sounds
    }

    private func voice(for sentence: String) -> AVSpeechSynthesisVoice? {
        let spoken = NLLanguageRecognizer.dominantLanguage(for: sentence)?.rawValue
        let tag = PhoneVoiceChoice.tag(spoken: spoken, preferred: languages)
        return lock.withLock {
            if let known = voices[tag] { return known }
            let installed = AVSpeechSynthesisVoice.speechVoices().filter { !$0.voiceTraits.contains(.isNoveltyVoice) && !$0.voiceTraits.contains(.isPersonalVoice) }
            let plain = AVSpeechSynthesisVoice(language: tag)
            let same = installed.filter { $0.language == (plain?.language ?? tag) }
            let best = same.max { $0.quality.rawValue < $1.quality.rawValue }
            let chosen = best.flatMap { $0.quality.rawValue > (plain?.quality.rawValue ?? 0) ? $0 : nil } ?? plain
            voices[tag] = chosen
            return chosen
        }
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
