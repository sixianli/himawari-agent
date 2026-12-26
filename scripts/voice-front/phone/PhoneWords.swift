import AVFoundation
import Foundation

struct PhoneHeard: Codable {
    let `case`: String
    let engine: String
    let text: String
}

final class FinalWords: @unchecked Sendable {
    private let lock = NSLock()
    private var words = ""

    func add(_ piece: TranscriptPiece) {
        guard piece.isFinal else { return }
        lock.withLock { words += piece.text }
    }

    var text: String {
        lock.withLock { words }
    }
}

@main
struct PhoneWords {
    static func main() async throws {
        let folder = URL(fileURLWithPath: CommandLine.arguments[1])
        let out = URL(fileURLWithPath: CommandLine.arguments[2])
        let recordings = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
            .filter { $0.pathExtension == "wav" && $0.lastPathComponent.hasPrefix("t") }
            .sorted { $0.lastPathComponent < $1.lastPathComponent }
        var heard: [PhoneHeard] = []
        for engine in SpeechEngine.allCases {
            do {
                for recording in recordings {
                    let name = recording.deletingPathExtension().lastPathComponent
                    let text = try await words(in: recording, engine: engine)
                    print(engine.rawValue, name, text)
                    heard.append(PhoneHeard(case: name, engine: engine.rawValue, text: text))
                }
            } catch {
                print(engine.rawValue, "failed:", error)
            }
        }
        try JSONEncoder().encode(heard).write(to: out)
        if heard.isEmpty { exit(1) }
    }

    static func words(in recording: URL, engine: SpeechEngine) async throws -> String {
        let pipeline = try await SpeechPipeline.make(preferred: Locale(identifier: "zh-CN"), sensitivity: .medium, engine: engine)
        let final = FinalWords()
        try await pipeline.start { final.add($0) }
        for buffer in try ownerChannel(recording) { pipeline.feed(buffer) }
        await pipeline.finish()
        return final.text
    }

    static func ownerChannel(_ recording: URL) throws -> [AVAudioPCMBuffer] {
        let file = try AVAudioFile(forReading: recording)
        let size = AVAudioFrameCount(file.processingFormat.sampleRate)
        guard let mono = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: file.processingFormat.sampleRate, channels: 1, interleaved: false) else { throw SpeechPipelineError.noAudioFormat }
        var buffers: [AVAudioPCMBuffer] = []
        while file.framePosition < file.length {
            guard let both = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: size),
                  let owner = AVAudioPCMBuffer(pcmFormat: mono, frameCapacity: size) else { throw SpeechPipelineError.noAudioFormat }
            try file.read(into: both, frameCount: size)
            guard both.frameLength > 0, let from = both.floatChannelData?[0], let to = owner.floatChannelData?[0] else { break }
            to.update(from: from, count: Int(both.frameLength))
            owner.frameLength = both.frameLength
            buffers.append(owner)
        }
        return buffers
    }
}
