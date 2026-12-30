#if canImport(Darwin)
import Darwin
#endif

public struct ProcessorTime: Equatable, Sendable {
    public let thread: Double
    public let process: Double

    public init(thread: Double, process: Double) {
        self.thread = thread
        self.process = process
    }

    public func since(_ earlier: ProcessorTime) -> ProcessorTime {
        ProcessorTime(thread: max(0, thread - earlier.thread), process: max(0, process - earlier.process))
    }

    var label: String {
        "cpu-\(Self.milliseconds(thread))-of-\(Self.milliseconds(max(thread, process)))"
    }

    private static func milliseconds(_ seconds: Double) -> Int {
        Int((seconds * 1000).rounded())
    }

    public static func used() -> ProcessorTime? {
        #if canImport(Darwin)
        ProcessorTime(
            thread: Double(clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID)) / 1_000_000_000,
            process: Double(clock_gettime_nsec_np(CLOCK_PROCESS_CPUTIME_ID)) / 1_000_000_000
        )
        #else
        nil
        #endif
    }
}
