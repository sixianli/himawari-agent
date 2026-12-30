#if os(macOS)
import Foundation
import HimawariCore
import Synchronization

public enum FileReadingTask {
    private static let interval: TimeInterval = 60 * 60

    private struct Standing: @unchecked Sendable {
        let activity: NSBackgroundActivityScheduler
    }

    private static let standing = Mutex<Standing?>(nil)

    public static func schedule() {
        let isWanted = (try? DeviceFiles.shared?.book.read()).map { $0.on && !$0.folders.isEmpty } ?? false
        standing.withLock { kept in
            if !isWanted {
                kept?.activity.invalidate()
                kept = nil
            } else if kept == nil {
                kept = Standing(activity: started())
            }
        }
    }

    private static func started() -> NSBackgroundActivityScheduler {
        let activity = NSBackgroundActivityScheduler(identifier: (Bundle.main.bundleIdentifier ?? "himawari") + ".read-files")
        activity.repeats = true
        activity.interval = interval
        activity.qualityOfService = .background
        let running = Standing(activity: activity)
        activity.schedule { @Sendable completion in
            let finished = DeviceFiles.shared?.readAhead { running.activity.shouldDefer } ?? true
            completion(finished ? .finished : .deferred)
        }
        return activity
    }
}
#endif
