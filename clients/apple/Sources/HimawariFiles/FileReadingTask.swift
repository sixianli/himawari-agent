#if os(iOS)
import BackgroundTasks
import Foundation
import HimawariCore
import Synchronization

public enum FileReadingTask {
    static let identifier = (Bundle.main.bundleIdentifier ?? "himawari") + ".read-files"

    private struct Running: @unchecked Sendable {
        let task: BGTask
    }

    private final class Stop: Sendable {
        let asked = Atomic(false)
    }

    public static func install() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: nil) { @Sendable task in
            run(Running(task: task))
        }
    }

    public static func schedule() {
        guard let files = DeviceFiles.shared, let chosen = try? files.book.read(), chosen.on, !chosen.folders.isEmpty else {
            return BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: identifier)
        }
        let request = BGProcessingTaskRequest(identifier: identifier)
        request.requiresExternalPower = true
        try? BGTaskScheduler.shared.submit(request)
    }

    private static func run(_ running: Running) {
        schedule()
        let stop = Stop()
        running.task.expirationHandler = { stop.asked.store(true, ordering: .relaxed) }
        DispatchQueue.global(qos: .utility).async {
            let finished = DeviceFiles.shared?.readAhead { stop.asked.load(ordering: .relaxed) } ?? true
            running.task.setTaskCompleted(success: finished)
        }
    }
}
#endif
