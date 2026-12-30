#if os(iOS)
@preconcurrency import AVFoundation
import Foundation
import HimawariCore
import HimawariListenEngine

@MainActor
final class SpokenReplyReader {
    private let synthesizer = AVSpeechSynthesizer()
    private var reader = SentenceReader()
    private let voice = ChosenVoice()

    init() {
        synthesizer.usesApplicationAudioSession = true
    }

    var isSpeaking: Bool {
        synthesizer.isSpeaking
    }

    func reset() {
        reader = SentenceReader()
        voice.chooseAgain()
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
        utterance.voice = voice.installed()
        synthesizer.speak(utterance)
    }

    func stop() {
        synthesizer.stopSpeaking(at: .immediate)
    }
}
#endif
