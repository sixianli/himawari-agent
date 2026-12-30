#if os(macOS)
@preconcurrency import AVFoundation
import Foundation
import HimawariListenEngine
import Synchronization

final class VoiceCallbackTrace: NSObject, AVSpeechSynthesizerDelegate, Sendable {
    private let seen = Mutex<[String]>([])

    static func follow(_ sentence: String) async {
        let trace = VoiceCallbackTrace()
        let synthesizer = AVSpeechSynthesizer()
        synthesizer.delegate = trace
        let utterance = AVSpeechUtterance(string: sentence)
        utterance.voice = HimawariVoice.chosen(language: "zh-Hans")
        synthesizer.write(utterance) { made in
            guard let made = made as? AVAudioPCMBuffer else { return trace.note("other") }
            trace.note(made.frameLength == 0 ? "EMPTY" : "\(Int(Double(made.frameLength) * 1000 / made.format.sampleRate))")
        }
        try? await Task.sleep(for: .seconds(4))
        print("CALLBACKS \(sentence) voice=\(utterance.voice?.identifier ?? "none") \(trace.seen.withLock { $0 }.joined(separator: " "))")
        withExtendedLifetime(synthesizer) {}
    }

    private func note(_ what: String) { seen.withLock { $0.append(what) } }

    func speechSynthesizer(_: AVSpeechSynthesizer, didStart _: AVSpeechUtterance) { note("START") }
    func speechSynthesizer(_: AVSpeechSynthesizer, didFinish _: AVSpeechUtterance) { note("FINISH") }
    func speechSynthesizer(_: AVSpeechSynthesizer, didCancel _: AVSpeechUtterance) { note("CANCEL") }
}
#endif
