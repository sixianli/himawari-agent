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

package final class ChosenVoice: @unchecked Sendable {
    private let language: String?
    private let lock = NSLock()
    private var identifier: String?

    package init(language: String? = nil, startingWith identifier: String? = nil) {
        self.language = language
        self.identifier = identifier
    }

    package func installed() -> AVSpeechSynthesisVoice? {
        if let kept = lock.withLock({ identifier }).flatMap({ AVSpeechSynthesisVoice(identifier: $0) }) { return kept }
        let voice = language.map { HimawariVoice.chosen(language: $0) } ?? HimawariVoice.chosen()
        lock.withLock { identifier = voice?.identifier }
        return voice
    }

    package func chooseAgain() {
        lock.withLock { identifier = nil }
    }
}

package final class PhoneVoice: VoiceSpeech, @unchecked Sendable {
    private static let shortest = "好"
    private static let changes: [Notification.Name] = {
        var names = [AVSpeechSynthesizer.availableVoicesDidChangeNotification]
        #if os(iOS)
        names.append(AVAudioSession.mediaServicesWereResetNotification)
        #endif
        return names
    }()

    private let voice: ChosenVoice
    private let lock = NSLock()
    private var reader = SentenceSpeaker()
    private var last: Task<Void, Never>?
    private var watching: [NSObjectProtocol] = []

    package init(language: String? = nil, startingWith identifier: String? = nil) {
        voice = ChosenVoice(language: language, startingWith: identifier)
        watching = Self.changes.map { change in
            NotificationCenter.default.addObserver(forName: change, object: nil, queue: nil) { [weak self] _ in self?.startAfresh() }
        }
        warmUp()
    }

    deinit {
        for observer in watching { NotificationCenter.default.removeObserver(observer) }
    }

    package func sound(saying sentence: String) -> AsyncStream<Data> {
        let (sounds, arrive) = AsyncStream.makeStream(of: Data.self)
        let turner = SoundTurner()
        let reading = inTurn(saying: sentence) { made in
            let sound = turner.turn(made)
            if !sound.isEmpty { arrive.yield(sound) }
        } then: {
            arrive.finish()
        }
        arrive.onTermination = { _ in reading.cancel() }
        return sounds
    }

    private func startAfresh() {
        voice.chooseAgain()
        lock.withLock { reader = SentenceSpeaker() }
        warmUp()
    }

    private func warmUp() {
        inTurn(saying: Self.shortest) { _ in }
    }

    @discardableResult
    private func inTurn(saying sentence: String, hear: @escaping @Sendable (AVAudioPCMBuffer) -> Void, then: @escaping @Sendable () -> Void = {}) -> Task<Void, Never> {
        lock.withLock {
            let reading = Task.detached(priority: .userInitiated) { [last, weak self] in
                await last?.value
                if let self, !Task.isCancelled {
                    await self.lock.withLock({ self.reader }).read(sentence, voice: self.voice.installed(), hear: hear)
                }
                then()
            }
            last = reading
            return reading
        }
    }
}

package final class SentenceSpeaker: NSObject, AVSpeechSynthesizerDelegate, @unchecked Sendable {
    private let synthesizer = AVSpeechSynthesizer()
    private let lock = NSLock()
    private var ends: [ObjectIdentifier: AsyncStream<Void>.Continuation] = [:]

    package override init() {
        super.init()
        #if os(iOS)
        synthesizer.usesApplicationAudioSession = true
        #endif
        synthesizer.delegate = self
    }

    package func read(_ sentence: String, voice: AVSpeechSynthesisVoice?, hear: @escaping @Sendable (AVAudioPCMBuffer) -> Void) async {
        guard !Task.isCancelled else { return }
        let utterance = AVSpeechUtterance(string: sentence)
        utterance.voice = voice
        utterance.prefersAssistiveTechnologySettings = false
        let (untilTheEnd, end) = AsyncStream.makeStream(of: Void.self)
        lock.withLock { ends[ObjectIdentifier(utterance)] = end }
        synthesizer.write(utterance) { made in
            if let made = made as? AVAudioPCMBuffer, made.frameLength > 0 { hear(made) }
        }
        for await _ in untilTheEnd {}
        if Task.isCancelled { synthesizer.stopSpeaking(at: .immediate) }
        finish(utterance)
    }

    package func speechSynthesizer(_: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) { finish(utterance) }

    package func speechSynthesizer(_: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) { finish(utterance) }

    private func finish(_ utterance: AVSpeechUtterance) {
        lock.withLock { ends.removeValue(forKey: ObjectIdentifier(utterance)) }?.finish()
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
