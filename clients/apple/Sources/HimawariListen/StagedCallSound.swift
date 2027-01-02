#if os(iOS) && DEBUG
import Foundation
import HimawariCore
import HimawariEar

final class StagedCallSound: StandbyHearing, @unchecked Sendable {
    private static let everyMs = 20
    private static let playingCheck = Duration.milliseconds(40)

    private let senses: StagedSenses
    private let onMicrophone: @Sendable (_ samples: [Float], _ rate: Double) -> Void
    private let someoneSpeaks: @Sendable () -> Void
    private let condition: @Sendable (String) -> Void
    private let queue = DispatchQueue(label: "himawari.voice-call.staged")
    private let lock = NSLock()
    private var microphone = StagedMicrophone()
    private var speaker = StagedSpeaker()
    private var room = StagedRoom()
    private var ear = try? EarWhileSpeaking()
    private var covered = false
    private var heardLevels: [Double] = []
    private var muted = false
    private var timer: DispatchSourceTimer?
    private var ticked = ProcessInfo.processInfo.systemUptime

    init(
        senses: StagedSenses,
        onMicrophone: @escaping @Sendable (_ samples: [Float], _ rate: Double) -> Void,
        someoneSpeaks: @escaping @Sendable () -> Void,
        condition: @escaping @Sendable (String) -> Void
    ) {
        self.senses = senses
        self.onMicrophone = onMicrophone
        self.someoneSpeaks = someoneSpeaks
        self.condition = condition
    }

    func start() async throws {
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now(), repeating: .milliseconds(Self.everyMs))
        timer.setEventHandler { [weak self] in self?.tick() }
        lock.withLock {
            self.timer = timer
            ticked = ProcessInfo.processInfo.systemUptime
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

    func resume() { lock.withLock {
        speaker.paused = false
        ear?.wasMistaken()
    } }

    func stop() -> Int { lock.withLock { speaker.stop() } }

    func finishPlaying(reply: Int) async {
        while lock.withLock({ speaker.isPlaying(reply: reply) }), !Task.isCancelled {
            try? await Task.sleep(for: Self.playingCheck)
        }
    }

    private func tick() {
        let words = senses.takeWords()
        let (steps, told) = lock.withLock { hear(words) }
        for step in steps {
            switch step {
            case let .sound(samples): onMicrophone(samples, Double(VoicePCM.microphoneRate))
            case .someoneSpeaks: someoneSpeaks()
            }
        }
        if let told { condition(told) }
    }

    private func hear(_ words: [Float]?) -> (steps: [EarWhileSpeaking.Step], told: String?) {
        let at = ticked
        ticked = ProcessInfo.processInfo.systemUptime
        let passed = ticked - at
        let speaking = speaker.isPlaying && !speaker.paused
        let played = speaker.pass(seconds: passed)
        if let words { microphone.say(words) }
        let said = microphone.pass(seconds: passed)
        guard !said.isEmpty else { return ([], nil) }
        let playing = said.indices.map { index in
            let from = index * played.count / said.count
            let part = played[from ..< max(from + 1, (index + 1) * played.count / said.count)]
            return part.reduce(0, +) / Float(part.count)
        }
        let heard = room.microphone(playing: playing, words: said)
        let samples = muted ? [Float](repeating: 0, count: heard.count) : heard
        if !muted { heardLevels = VoiceLevel.lastFour(heardLevels + [VoiceLevel.share(decibels: VoicePCM.decibels(heard))]) }
        ear?.played(playing, at: at)
        let steps = ear?.heard(samples, at: at, speaking: speaking) ?? [.sound(samples)]
        let wasCovered = covered
        covered = ear?.covers(at) ?? false
        return (steps, wasCovered && !covered ? ear.map { "staged-\($0.report.told)" } : nil)
    }
}
#endif
