import Foundation

public struct MainWorkTotals: Equatable, Sendable {
    public var seconds: [String: Double]
    public var notes: [String: Int]
    public var processor: ProcessorTime?

    public init(seconds: [String: Double] = [:], notes: [String: Int] = [:], processor: ProcessorTime? = nil) {
        self.seconds = seconds
        self.notes = notes
        self.processor = processor
    }

    public func since(_ earlier: MainWorkTotals) -> MainWorkTotals {
        MainWorkTotals(
            seconds: seconds.reduce(into: [:]) { result, entry in
                let spent = entry.value - (earlier.seconds[entry.key] ?? 0)
                if spent > 0 { result[entry.key] = spent }
            },
            notes: notes.reduce(into: [:]) { result, entry in
                let times = entry.value - (earlier.notes[entry.key] ?? 0)
                if times > 0 { result[entry.key] = times }
            },
            processor: earlier.processor.flatMap { processor?.since($0) }
        )
    }

    public var label: String {
        let heavy = seconds
            .map { (name: $0.key, milliseconds: Int(($0.value * 1000).rounded())) }
            .filter { $0.milliseconds > 0 }
            .sorted { ($1.milliseconds, $0.name) < ($0.milliseconds, $1.name) }
            .prefix(Self.namedAtMost)
            .map { "\($0.name)-\($0.milliseconds)" }
        let parts = heavy + notes.keys.sorted().prefix(Self.namedAtMost)
        let named = parts.isEmpty ? ["unmarked"] : parts
        return ([processor?.label].compactMap(\.self) + named).joined(separator: ":")
    }

    private static let namedAtMost = 3
}

@MainActor
public final class MainWork {
    public static let shared = MainWork()
    public static let jumpButtonBuilt = "jump-button-built"

    public private(set) var totals = MainWorkTotals()
    private var nested: [Double] = []
    private let uptime: () -> Double
    private let processor: () -> ProcessorTime?

    public init(
        uptime: @escaping () -> Double = { ProcessInfo.processInfo.systemUptime },
        processor: @escaping () -> ProcessorTime? = ProcessorTime.used
    ) {
        self.uptime = uptime
        self.processor = processor
    }

    public func reading() -> MainWorkTotals {
        var now = totals
        now.processor = processor()
        return now
    }

    public func measure<Result>(_ name: String, _ work: () throws -> Result) rethrows -> Result {
        let started = uptime()
        nested.append(0)
        defer {
            let whole = uptime() - started
            let inside = nested.removeLast()
            totals.seconds[name, default: 0] += max(0, whole - inside)
            if !nested.isEmpty { nested[nested.count - 1] += whole }
        }
        return try work()
    }

    public func note(_ name: String) {
        totals.notes[name, default: 0] += 1
    }
}
