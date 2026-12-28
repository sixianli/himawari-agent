@preconcurrency import AVFoundation
import Foundation

@main struct DictationProbe {
    enum Kind: String, CaseIterable { case tone, silence, speech }

    final class Notes: @unchecked Sendable {
        private let lock = NSLock()
        private var pieces: [String] = []
        func add(_ text: String) { lock.withLock { pieces.append(text) } }
        var last: String { lock.withLock { "\(pieces.count) 段，最后：\(pieces.last ?? "无")" } }
    }

    static let format = AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 1)!

    static func samples(_ kind: Kind, speech: [Float]) -> [Float] {
        switch kind {
        case .tone: (0 ..< 144_000).map { Float(0.2 * sin(2 * .pi * 220 * Double($0) / 48_000)) }
        case .silence: [Float](repeating: 0, count: 144_000)
        case .speech: speech
        }
    }

    static func buffer(_ samples: ArraySlice<Float>) -> AVAudioPCMBuffer {
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(samples.count))!
        buffer.frameLength = AVAudioFrameCount(samples.count)
        for (place, sample) in samples.enumerated() { buffer.floatChannelData![0][place] = sample }
        return buffer
    }

    static func timed(_ name: String, limit: Double = 8, _ work: @escaping @Sendable () async -> Void) async {
        let start = ContinuousClock.now
        let (ends, end) = AsyncStream.makeStream(of: Bool.self)
        Task { await work(); end.yield(true) }
        Task { try? await Task.sleep(for: .seconds(limit)); end.yield(false) }
        for await done in ends {
            print("PROBE   \(name): \(done ? "返回" : "没返回") \((ContinuousClock.now - start).formatted(.units(allowed: [.milliseconds])))")
            return
        }
    }

    static func feed(_ pipeline: SpeechPipeline, _ samples: [Float], paced: Bool) async {
        var from = 0
        while from < samples.count {
            let to = min(samples.count, from + 960)
            pipeline.feed(buffer(samples[from ..< to]))
            from = to
            if paced { try? await Task.sleep(for: .milliseconds(20)) }
        }
    }

    static func main() async throws {
        setbuf(stdout, nil)
        let file = try AVAudioFile(forReading: URL(fileURLWithPath: CommandLine.arguments[1]))
        let read = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length))!
        try file.read(into: read)
        let converter = AVAudioConverter(from: file.processingFormat, to: format)!
        let turned = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(Double(file.length) * 48_000 / file.processingFormat.sampleRate) + 64)!
        nonisolated(unsafe) var supplied = false
        var problem: NSError?
        converter.convert(to: turned, error: &problem) { _, status in
            status.pointee = supplied ? .endOfStream : .haveData
            supplied = true
            return read
        }
        let speech = Array(UnsafeBufferPointer(start: turned.floatChannelData![0], count: Int(turned.frameLength)))
        print("PROBE 说话的录音 \(speech.count / 48) 毫秒")
        for paced in [false, true] {
            for kind in Kind.allCases {
                for step in ["直接收尾", "中间定稿一次再收尾", "定稿没等完就收尾"] {
                    let notes = Notes()
                    let clock = ContinuousClock.now
                    let pipeline = try await SpeechPipeline.make(preferred: Locale(identifier: "zh-CN"), sensitivity: .medium, engine: .dictation, keepsEverySound: true)
                    try await pipeline.start { notes.add($0.text) }
                    print("PROBE \(kind.rawValue) \(paced ? "按真实速度" : "一口气") \(step)，准备 \((ContinuousClock.now - clock).formatted(.units(allowed: [.milliseconds])))")
                    await feed(pipeline, samples(kind, speech: speech), paced: paced)
                    if step == "中间定稿一次再收尾" { await timed("定稿到 0.5 秒") { await pipeline.finalize(through: 0.5) } }
                    if step == "定稿没等完就收尾" { Task { await pipeline.finalize(through: 1) } }
                    await timed("收尾") { await pipeline.finish() }
                    await timed("立刻取消") { await pipeline.cancel() }
                    print("PROBE   \(notes.last)")
                }
            }
        }
        exit(0)
    }
}
