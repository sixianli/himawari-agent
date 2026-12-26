import Foundation

public enum VoicePCM {
    public static let microphoneRate = 16_000

    public static func samples(_ pcm16: Data) -> [Float] {
        let count = pcm16.count / MemoryLayout<Int16>.size
        return pcm16.withUnsafeBytes { raw in
            (0 ..< count).map { Float(Int16(littleEndian: raw.loadUnaligned(fromByteOffset: $0 * MemoryLayout<Int16>.size, as: Int16.self))) / 32_768 }
        }
    }

    public static func decibels(_ samples: [Float]) -> Double {
        guard !samples.isEmpty else { return -.infinity }
        let power = samples.reduce(into: Float(0)) { $0 += $1 * $1 } / Float(samples.count)
        return power > 0 ? Double(10 * log10(power)) : -.infinity
    }
}
