#if os(iOS)
@preconcurrency import AVFoundation
import Foundation
import HimawariCore
import HimawariListenEngine

@MainActor
final class SpokenReplyReader {
    private let synthesizer = AVSpeechSynthesizer()
    private var reader = SentenceReader()
    private var voice: AVSpeechSynthesisVoice?

    init() {
        synthesizer.usesApplicationAudioSession = true
    }

    var isSpeaking: Bool {
        synthesizer.isSpeaking
    }

    func reset() {
        reader = SentenceReader()
        voice = nil
    }

    func grow(_ fullText: String) {
        for sentence in reader.next(fullText: fullText) { say(sentence) }
    }

    func finish(_ fullText: String) {
        for sentence in reader.finish(fullText: fullText) { say(sentence) }
    }

    func say(_ text: String) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        let utterance = AVSpeechUtterance(string: trimmed)
        if voice == nil { voice = HimawariVoice.chosen() }
        utterance.voice = voice
        synthesizer.speak(utterance)
    }

    func stop() {
        synthesizer.stopSpeaking(at: .immediate)
    }
}
#endif
