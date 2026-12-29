#if os(macOS)
import CoreGraphics

@MainActor
enum MacTypingPause {
    static let needed = Duration.seconds(3)
    static let settle = Duration.milliseconds(150)
    static let poll = Duration.milliseconds(50)
    static let longestWait = Duration.seconds(60)

    static func wait() async throws -> Bool {
        let clock = ContinuousClock()
        let deadline = clock.now + longestWait
        while clock.now < deadline {
            if sinceLastKey() >= needed {
                try await Task.sleep(for: settle)
                if sinceLastKey() >= needed { return true }
            }
            try await Task.sleep(for: poll)
        }
        return false
    }

    static func sinceLastKey() -> Duration {
        let kinds: [CGEventType] = [.keyDown, .keyUp, .flagsChanged]
        return .seconds(kinds.map { CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: $0) }.min() ?? 0)
    }
}
#endif
