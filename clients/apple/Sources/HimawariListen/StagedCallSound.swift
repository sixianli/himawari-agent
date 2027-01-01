#if os(iOS) && DEBUG
import Foundation
import HimawariCore

final class StagedCallSound: StandbyHearing, @unchecked Sendable {
    private static let everyMs = 20
    private static let playingCheck = Duration.milliseconds(40)

    private let senses: StagedSenses
    private let onMicrophone: @Sendable (_ samples: [Float], _ rate: Double) -> Void
    private let condition: @Sendable (String) -> Void
    private let queue = DispatchQueue(label: "himawari.voice-call.staged")
    private let lock = NSLock()
    private var microphone = StagedMicrophone()
    private var speaker = StagedSpeaker()
    private var heardLevels: [Double] = []
    private var muted = false
    private var timer: DispatchSourceTimer?
    private var ticked = ContinuousClock.now

    init(
        senses: StagedSenses,
        onMicrophone: @escaping @Sendable (_ samples: [Float], _ rate: Double) -> Void,
        condition: @escaping @Sendable (String) -> Void
    ) {
        self.senses = senses
        self.onMicrophone = onMicrophone
        self.condition = condition
    }

    func start() async throws {
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now(), repeating: .milliseconds(Self.everyMs))
        timer.setEventHandler { [weak self] in self?.tick() }
        lock.withLock {
            self.timer = timer
            ticked = ContinuousClock.now
        }
        timer.activate()
        condition("staged")
    }

    func close() async {
        lock.withLock {
            timer?.cancel()
            timer = nil
            _ = speaker.stop()
        }
    }

    func mute(_ muted: Bool) { lock.withLock { self.muted = muted } }

    var route: StandbyRoute { senses.wearsHeadset ? StandbyRoute(microphone: .headset, ears: true, source: .airpods) : StandbyRoute() }

    func talk() {}

    func rest() {
        lock.withLock {
            muted = false
            heardLevels = []
            _ = speaker.stop()
        }
    }

    func levels() -> [Double] { lock.withLock { heardLevels } }

    func ring(_ sound: Data) async { try? await Task.sleep(for: .milliseconds(VoicePCM.milliseconds(sound))) }

    func begin(reply: Int) { lock.withLock { speaker.begin(reply: reply) } }

    func play(_ sound: Data) { lock.withLock { speaker.play(sound) } }

    func pause() { lock.withLock { speaker.paused = true } }

    func resume() { lock.withLock { speaker.paused = false } }

    func stop() -> Int { lock.withLock { speaker.stop() } }

    func finishPlaying(reply: Int) async {
        while lock.withLock({ speaker.isPlaying(reply: reply) }), !Task.isCancelled {
            try? await Task.sleep(for: Self.playingCheck)
        }
    }

    private func tick() {
        let words = senses.takeWords()
        let heard: [Float] = lock.withLock {
            let now = ContinuousClock.now
            let passed = (now - ticked) / .seconds(1)
            ticked = now
            speaker.pass(seconds: passed)
            if let words { microphone.say(words) }
            let heard = microphone.pass(seconds: passed)
            guard !heard.isEmpty, !muted else { return [Float](repeating: 0, count: heard.count) }
            heardLevels = VoiceLevel.lastFour(heardLevels + [VoiceLevel.share(decibels: VoicePCM.decibels(heard))])
            return heard
        }
        if !heard.isEmpty { onMicrophone(heard, Double(VoicePCM.microphoneRate)) }
    }
}
#endif
