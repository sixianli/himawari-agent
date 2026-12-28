@preconcurrency import AVFoundation
import Foundation

@main struct DictationProbe {
    final class Notes: @unchecked Sendable {
        private let lock = NSLock()
        private var pieces: [String] = []
        func add(_ text: String) { lock.withLock { pieces.append(text) } }
        var last: String { lock.withLock { "\(pieces.count) 段，最后：\(pieces.last ?? "无")" } }
    }

    static let format = AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 1)!

    static func note(_ line: String) { FileHandle.standardOutput.write(Data((line + "\n").utf8)) }

    static func buffer(_ samples: ArraySlice<Float>) -> AVAudioPCMBuffer {
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(samples.count))!
        buffer.frameLength = AVAudioFrameCount(samples.count)
        for (place, sample) in samples.enumerated() { buffer.floatChannelData![0][place] = sample }
        return buffer
    }

    static func timed(_ name: String, limit: Double = 3, _ work: @escaping @Sendable () async -> Void) async {
        let start = ContinuousClock.now
        let (ends, end) = AsyncStream.makeStream(of: Bool.self)
        Task { await work(); end.yield(true) }
        Task { try? await Task.sleep(for: .seconds(limit)); end.yield(false) }
        for await done in ends {
            note("PROBE   \(name): \(done ? "返回" : "没返回") \((ContinuousClock.now - start).formatted(.units(allowed: [.milliseconds])))")
            return
        }
    }

    static func feed(_ pipeline: SpeechPipeline, _ samples: [Float], chunk: Int) async {
        var from = 0
        while from < samples.count {
            let to = min(samples.count, from + chunk)
            pipeline.feed(buffer(samples[from ..< to]))
            from = to
        }
    }

    static func main() async throws {
        let file = try AVAudioFile(forReading: URL(fileURLWithPath: CommandLine.arguments[1]))
        let read = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length))!
        try file.read(into: read)
        let converter = AVAudioConverter(from: file.processingFormat, to: format)!
        let turned = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(Double(file.length) * 48_000 / file.processingFormat.sampleRate) + 64)!
        nonisolated(unsafe) var supplied = false
        var problem: NSError?
        converter.convert(to: turned, error: &problem) { _, status in
            guard !supplied else {
                status.pointee = .endOfStream
                return nil
            }
            supplied = true
            status.pointee = .haveData
            return read
        }
        let speech = Array(UnsafeBufferPointer(start: turned.floatChannelData![0], count: Int(turned.frameLength)))
        note("PROBE 说话的录音 \(speech.count / 48) 毫秒")
        for chunk in [960, 48_000, 240_000] {
            for through in [0.5, 1.0, 2.5, 60.0] {
                let notes = Notes()
                let pipeline = try await SpeechPipeline.make(preferred: Locale(identifier: "zh-CN"), sensitivity: .medium, engine: .dictation, keepsEverySound: true)
                try await pipeline.start { notes.add($0.text) }
                note("PROBE 每块 \(chunk / 48) 毫秒，定稿到 \(through) 秒")
                await feed(pipeline, speech, chunk: chunk)
                await timed("定稿") { await pipeline.finalize(through: through) }
                await timed("收尾") { await pipeline.finish() }
                await timed("取消") { await pipeline.cancel() }
                note("PROBE   \(notes.last)")
            }
        }
        exit(0)
    }
}
