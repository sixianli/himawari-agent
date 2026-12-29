#if canImport(Darwin)
import Foundation

public final class HandoverUploads: NSObject, HandoverTransport, URLSessionDataDelegate, @unchecked Sendable {
    public typealias Answered = @Sendable (_ label: String, _ status: Int?, _ body: Data) async -> Void

    static let prefix = "himawari-handover-"
    static let appSession = prefix + "app"

    private struct TaskKey: Hashable {
        let session: String?
        let task: Int
    }

    private let appGroup: String?
    private let runsInAnExtension: Bool
    private let lock = NSLock()
    private var sessions: [String: URLSession] = [:]
    private var bodies: [TaskKey: Data] = [:]
    private var wakes: [String: @MainActor @Sendable () -> Void] = [:]
    private var answered: Answered?
    private var work: Task<Void, Never>?

    public init(appGroup: String?, runsInAnExtension: Bool) {
        self.appGroup = appGroup
        self.runsInAnExtension = runsInAnExtension
    }

    public static func owns(_ identifier: String) -> Bool {
        identifier.hasPrefix(prefix)
    }

    public func tell(_ answered: @escaping Answered) {
        lock.withLock { self.answered = answered }
    }

    public func upload(_ request: URLRequest, from file: URL, label: String, notBefore: Date?) {
        let name = runsInAnExtension ? HandoverPart(name: label).map { Self.prefix + $0.shareId } : nil
        let task = session(name ?? Self.appSession).uploadTask(with: request, fromFile: file)
        task.taskDescription = label
        task.earliestBeginDate = notBefore
        task.resume()
    }

    public func underway(_ parts: [HandoverPart]) async -> Set<String> {
        var labels: Set<String> = []
        for name in Set(parts.map { Self.prefix + $0.shareId }).union([Self.appSession]) {
            labels.formUnion(await session(name).allTasks.compactMap(\.taskDescription))
        }
        return labels
    }

    public func woken(for identifier: String, finished: @escaping @MainActor @Sendable () -> Void) {
        lock.withLock { wakes[identifier] = finished }
        _ = session(identifier)
    }

    private func session(_ identifier: String) -> URLSession {
        lock.withLock {
            if let session = sessions[identifier] { return session }
            let configuration = URLSessionConfiguration.background(withIdentifier: identifier)
            configuration.sharedContainerIdentifier = appGroup
            configuration.isDiscretionary = false
            configuration.sessionSendsLaunchEvents = true
            let session = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
            sessions[identifier] = session
            return session
        }
    }

    private func then(_ step: @escaping @Sendable () async -> Void) {
        lock.withLock {
            let before = work
            work = Task {
                await before?.value
                await step()
            }
        }
    }

    public func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        let key = TaskKey(session: session.configuration.identifier, task: dataTask.taskIdentifier)
        lock.withLock { bodies[key, default: Data()].append(data) }
    }

    public func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?) {
        let key = TaskKey(session: session.configuration.identifier, task: task.taskIdentifier)
        let (body, answered) = lock.withLock { (bodies.removeValue(forKey: key) ?? Data(), self.answered) }
        guard let label = task.taskDescription, let answered else { return }
        let status = error == nil ? (task.response as? HTTPURLResponse)?.statusCode : nil
        then { await answered(label, status, body) }
    }

    public func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        guard let identifier = session.configuration.identifier,
              let finished = lock.withLock({ wakes.removeValue(forKey: identifier) }) else { return }
        then { await finished() }
    }
}
#endif
