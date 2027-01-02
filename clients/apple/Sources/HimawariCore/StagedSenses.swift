#if DEBUG
import Foundation

public struct StagedSenses: Sendable {
    public static let folderKey = "HIMAWARI_STAGED_SENSES"

    private let folder: URL

    public init(folder: URL) {
        self.folder = folder
    }

    public static func launched(_ environment: [String: String] = ProcessInfo.processInfo.environment) -> StagedSenses? {
        guard let folder = environment[folderKey], !folder.isEmpty else { return nil }
        return StagedSenses(folder: URL(fileURLWithPath: folder, isDirectory: true))
    }

    public var camera: URL { folder.appendingPathComponent("camera", isDirectory: true) }
    public var screen: URL { folder.appendingPathComponent("screen", isDirectory: true) }

    public var wearsHeadset: Bool { FileManager.default.fileExists(atPath: folder.appendingPathComponent("headset").path) }

    public static func frames(in folder: URL) -> [URL] {
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
        return files.sorted { $0.lastPathComponent < $1.lastPathComponent }
    }

    public func takeWords() -> [Float]? {
        let said = folder.appendingPathComponent("said.pcm")
        guard let sound = try? Data(contentsOf: said), !sound.isEmpty else { return nil }
        try? FileManager.default.removeItem(at: said)
        return VoicePCM.samples(sound)
    }
}

public struct StagedMicrophone: Sendable {
    private var waiting: [Float] = []
    private var owed = 0.0
    private let rate: Double

    public init(rate: Int = VoicePCM.microphoneRate) {
        self.rate = Double(rate)
    }

    public mutating func say(_ words: [Float]) { waiting += words }

    public mutating func pass(seconds: TimeInterval) -> [Float] {
        owed += seconds * rate
        let due = Int(owed)
        owed -= Double(due)
        let words = Array(waiting.prefix(due))
        waiting.removeFirst(words.count)
        return words + [Float](repeating: 0, count: due - words.count)
    }
}

public struct StagedSpeaker: Sendable {
    private var playback = VoicePlayback(framesPerSecond: VoicePCM.speakerRate)
    private var waiting: [(ticket: VoicePlayback.Ticket, samples: ArraySlice<Float>)] = []
    public var paused = false

    public init() {}

    public var isPlaying: Bool { playback.isPlaying }

    public func isPlaying(reply: Int) -> Bool { playback.isPlaying(reply: reply) }

    public mutating func begin(reply: Int) { playback.begin(reply: reply) }

    public mutating func play(_ sound: Data) {
        let samples = VoicePCM.samples(sound)
        guard !samples.isEmpty else { return }
        let ticket = playback.queue(frames: samples.count)
        waiting.append((ticket, ([Float](repeating: 0, count: ticket.silence) + samples)[...]))
    }

    @discardableResult
    public mutating func pass(seconds: TimeInterval) -> [Float] {
        var left = Int(seconds * Double(VoicePCM.speakerRate))
        var played: [Float] = []
        while !paused, left > 0, let next = waiting.first {
            let part = next.samples.prefix(left)
            played += part
            left -= part.count
            waiting[0].samples = next.samples.dropFirst(part.count)
            guard waiting[0].samples.isEmpty else { break }
            waiting.removeFirst()
            playback.finished(next.ticket)
        }
        return played + [Float](repeating: 0, count: left)
    }

    public mutating func stop() -> Int {
        waiting = []
        paused = false
        return playback.stop()
    }
}

public struct StagedRoom: Sendable {
    private static let echoes: [(afterMs: Int, share: Float)] = [(12, 0.5), (19, -0.28), (31, 0.2), (47, -0.14), (74, 0.09), (110, 0.05)]
    private static let loudest: Float = 0.6

    private let rate: Int
    private var played: [Float]

    public init(rate: Int = VoicePCM.microphoneRate) {
        self.rate = rate
        played = [Float](repeating: 0, count: (Self.echoes.map(\.afterMs).max() ?? 0) * rate / 1000)
    }

    public mutating func microphone(playing: [Float], words: [Float]) -> [Float] {
        let before = played.count
        played += playing.map { Self.loudest * tanh($0 / Self.loudest) }
        let heard = words.indices.map { index in
            Self.echoes.reduce(words[index]) { sum, echo in sum + echo.share * played[before + index - echo.afterMs * rate / 1000] }
        }
        played.removeFirst(playing.count)
        return heard
    }
}
#endif
