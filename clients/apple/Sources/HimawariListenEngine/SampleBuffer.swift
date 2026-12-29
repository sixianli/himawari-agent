#if os(iOS) || os(macOS)
@preconcurrency import AVFoundation

package extension AVAudioPCMBuffer {
    static func holding(_ samples: [Float], format: AVAudioFormat) -> AVAudioPCMBuffer? {
        guard !samples.isEmpty, let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(samples.count)), let channel = buffer.floatChannelData?[0] else { return nil }
        buffer.frameLength = AVAudioFrameCount(samples.count)
        samples.withUnsafeBufferPointer { source in
            if let base = source.baseAddress { channel.update(from: base, count: samples.count) }
        }
        return buffer
    }
}

package extension AVAudioConverter {
    func packed(_ input: AVAudioPCMBuffer, format: AVAudioFormat) -> Data {
        let room = AVAudioFrameCount(Double(input.frameLength) * format.sampleRate / input.format.sampleRate) + 64
        guard let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: room) else { return Data() }
        nonisolated(unsafe) var supplied = false
        var problem: NSError?
        convert(to: output, error: &problem) { _, status in
            guard !supplied else {
                status.pointee = .noDataNow
                return nil
            }
            supplied = true
            status.pointee = .haveData
            return input
        }
        guard problem == nil, let packed = output.int16ChannelData?[0] else { return Data() }
        return Data(bytes: packed, count: Int(output.frameLength) * MemoryLayout<Int16>.size)
    }
}
#endif
