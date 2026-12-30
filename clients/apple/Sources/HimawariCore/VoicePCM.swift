import Foundation

public enum VoicePCM {
    public static let microphoneRate = 16_000
    public static let speakerRate = 48_000

    public static func samples(_ pcm16: Data) -> [Float] {
        let count = pcm16.count / MemoryLayout<Int16>.size
        return pcm16.withUnsafeBytes { raw in
            (0 ..< count).map { Float(Int16(littleEndian: raw.loadUnaligned(fromByteOffset: $0 * MemoryLayout<Int16>.size, as: Int16.self))) / 32_768 }
        }
    }

    public static func data(_ samples: [Float]) -> Data {
        samples.map { Int16(max(-32_768, min(32_767, ($0 * 32_768).rounded()))).littleEndian }.withUnsafeBytes { Data($0) }
    }

    public static func milliseconds(_ spoken: Data) -> Int {
        spoken.count / MemoryLayout<Int16>.size * 1000 / speakerRate
    }

    public static func pieces(_ samples: [Float], rate: Double) -> [[Float]] {
        let size = max(1, Int(rate / 50))
        return stride(from: 0, to: samples.count, by: size).map { Array(samples[$0 ..< min($0 + size, samples.count)]) }
    }

    public static func decibels(_ samples: [Float]) -> Double {
        guard !samples.isEmpty else { return -.infinity }
        let power = samples.reduce(into: Float(0)) { $0 += $1 * $1 } / Float(samples.count)
        return power > 0 ? Double(10 * log10(power)) : -.infinity
    }
}
