import Foundation

final class SocketPulse: Sendable {
    static let pingEvery: TimeInterval = 4
    static let silentTooLong: TimeInterval = 9

    private let questions: Questions
    private let watching: Task<Void, Never>

    init(
        every: TimeInterval = SocketPulse.pingEvery,
        silentTooLong: TimeInterval = SocketPulse.silentTooLong,
        countsBeforeHearing: Bool = true,
        ping: @escaping @Sendable (_ answered: @escaping @Sendable () -> Void) -> Void,
        silent: @escaping @Sendable () -> Void
    ) {
        let questions = Questions()
        self.questions = questions
        let unansweredTooMany = max(1, Int(silentTooLong / every))
        watching = Task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(every))
                guard !Task.isCancelled else { return }
                if questions.unanswered >= unansweredTooMany, countsBeforeHearing || questions.everAnswered {
                    silent()
                    return
                }
                questions.ask()
                ping { questions.answer() }
            }
        }
    }

    convenience init(_ task: URLSessionWebSocketTask, countsBeforeHearing: Bool = true) {
        self.init(
            countsBeforeHearing: countsBeforeHearing,
            ping: { answered in
                task.sendPing { error in
                    if error == nil { answered() }
                }
            },
            silent: { task.cancel(with: .goingAway, reason: nil) }
        )
    }

    deinit {
        watching.cancel()
    }

    func heard() {
        questions.answer()
    }

    func stop() {
        watching.cancel()
    }
}

private final class Questions: @unchecked Sendable {
    private let lock = NSLock()
    private var open = 0
    private var answered = false

    var unanswered: Int { lock.withLock { open } }
    var everAnswered: Bool { lock.withLock { answered } }

    func ask() {
        lock.withLock { open += 1 }
    }

    func answer() {
        lock.withLock {
            open = 0
            answered = true
        }
    }
}
