import Foundation
import os

public enum MainThreadWatch {
    private static let probeInterval: TimeInterval = 0.25
    private static let stallThreshold: TimeInterval = 1.0
    private static let stuckThreshold: TimeInterval = 5.0
    private static let logger = Logger(subsystem: Bundle.main.bundleIdentifier ?? "himawari", category: "main-thread-stall")
    private static let state = OSAllocatedUnfairLock(initialState: State())

    private struct State {
        var lastBeat = Date()
        var context = ""
        var timer: DispatchSourceTimer?
        var stuckReported = false
    }

    public static func setContext(_ context: String) {
        state.withLock { $0.context = context }
    }

    public static func start() {
        state.withLock { state in
            guard state.timer == nil else { return }
            state.lastBeat = Date()
            let timer = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .utility))
            timer.schedule(deadline: .now() + probeInterval, repeating: probeInterval)
            timer.setEventHandler { probe() }
            state.timer = timer
            timer.resume()
        }
    }

    private static func probe() {
        let stuck = state.withLock { state -> (TimeInterval, String)? in
            let gap = Date().timeIntervalSince(state.lastBeat)
            guard gap >= stuckThreshold, !state.stuckReported else { return nil }
            state.stuckReported = true
            return (gap, state.context)
        }
        if let stuck {
            logger.error("main thread stuck for \(stuck.0, format: .fixed(precision: 1)) s so far; \(stuck.1, privacy: .public)")
        }
        DispatchQueue.main.async {
            let stalled = state.withLock { state -> TimeInterval in
                let gap = Date().timeIntervalSince(state.lastBeat)
                state.lastBeat = Date()
                state.stuckReported = false
                return gap
            }
            if stalled >= stallThreshold + probeInterval {
                let context = state.withLock { $0.context }
                logger.error("main thread was busy for \(stalled, format: .fixed(precision: 1)) s; \(context, privacy: .public)")
            }
        }
    }
}
