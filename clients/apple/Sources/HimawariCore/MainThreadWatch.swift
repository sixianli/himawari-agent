import Foundation
import os

public enum MainThreadWatch {
    private static let probeInterval: TimeInterval = 0.25
    private static let stallThreshold: TimeInterval = 1.0
    private static let logger = Logger(subsystem: Bundle.main.bundleIdentifier ?? "himawari", category: "main-thread-stall")
    private static let state = OSAllocatedUnfairLock(initialState: State())

    private struct State {
        var lastBeat = Date()
        var context = ""
        var timer: DispatchSourceTimer?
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
        DispatchQueue.main.async {
            let stalled = state.withLock { state -> TimeInterval in
                let gap = Date().timeIntervalSince(state.lastBeat)
                state.lastBeat = Date()
                return gap
            }
            if stalled >= stallThreshold + probeInterval {
                let context = state.withLock { $0.context }
                logger.error("main thread was busy for \(stalled, format: .fixed(precision: 1)) s; \(context, privacy: .public)")
            }
        }
    }
}
