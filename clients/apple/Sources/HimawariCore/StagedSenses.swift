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
    private var waiting: [(ticket: VoicePlayback.Ticket, frames: Int)] = []
    public var paused = false

    public init() {}

    public var isPlaying: Bool { playback.isPlaying }

    public func isPlaying(reply: Int) -> Bool { playback.isPlaying(reply: reply) }

    public mutating func begin(reply: Int) { playback.begin(reply: reply) }

    public mutating func play(_ sound: Data) {
        let frames = sound.count / MemoryLayout<Int16>.size
        guard frames > 0 else { return }
        let ticket = playback.queue(frames: frames)
        waiting.append((ticket, frames + ticket.silence))
    }

    public mutating func pass(seconds: TimeInterval) {
        guard !paused else { return }
        var left = Int(seconds * Double(VoicePCM.speakerRate))
        while left > 0, let next = waiting.first {
            guard next.frames <= left else {
                waiting[0].frames -= left
                return
            }
            left -= next.frames
            waiting.removeFirst()
            playback.finished(next.ticket)
        }
    }

    public mutating func stop() -> Int {
        waiting = []
        paused = false
        return playback.stop()
    }
}
#endif
