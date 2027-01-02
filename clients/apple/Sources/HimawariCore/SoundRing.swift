import Synchronization

public final class SoundRing: @unchecked Sendable {
    public let capacity: Int
    private let slots: UnsafeMutablePointer<Float>
    private let written = Atomic<Int>(0)
    private let taken = Atomic<Int>(0)
    private let firstSampleAt = Atomic<UInt64>(0)

    public init(capacity: Int) {
        self.capacity = max(1, capacity)
        slots = .allocate(capacity: self.capacity)
        slots.initialize(repeating: 0, count: self.capacity)
    }

    deinit {
        slots.deallocate()
    }

    @discardableResult
    public func write(_ samples: UnsafeBufferPointer<Float>) -> Bool {
        let start = written.load(ordering: .relaxed)
        guard let source = samples.baseAddress, samples.count <= capacity - (start - taken.load(ordering: .acquiring)) else { return false }
        let offset = start % capacity
        let first = min(samples.count, capacity - offset)
        (slots + offset).update(from: source, count: first)
        if first < samples.count { slots.update(from: source + first, count: samples.count - first) }
        written.store(start + samples.count, ordering: .releasing)
        return true
    }

    @discardableResult
    public func write(_ samples: UnsafeBufferPointer<Float>, at seconds: Double, rate: Double) -> Bool {
        firstSampleAt.store((seconds - Double(written.load(ordering: .relaxed)) / rate).bitPattern, ordering: .releasing)
        return write(samples)
    }

    public func takeAll(rate: Double) -> (samples: [Float], at: Double) {
        let start = taken.load(ordering: .relaxed)
        let samples = takeAll()
        return (samples, Double(bitPattern: firstSampleAt.load(ordering: .acquiring)) + Double(start) / rate)
    }

    public func takeAll() -> [Float] {
        let start = taken.load(ordering: .relaxed)
        let count = written.load(ordering: .acquiring) - start
        guard count > 0 else { return [] }
        let offset = start % capacity
        let first = min(count, capacity - offset)
        let samples = Array(UnsafeBufferPointer(start: slots + offset, count: first)) + Array(UnsafeBufferPointer(start: slots, count: count - first))
        taken.store(start + count, ordering: .releasing)
        return samples
    }
}
