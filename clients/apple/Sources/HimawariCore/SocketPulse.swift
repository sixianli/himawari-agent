import Foundation

final class SocketPulse: Sendable {
    static let pingEvery: TimeInterval = 4
    static let silentTooLong: TimeInterval = 9

    private let liveness: LivenessDeadline
    private let watching: Task<Void, Never>

    init(
        every: TimeInterval = SocketPulse.pingEvery,
        silentTooLong: TimeInterval = SocketPulse.silentTooLong,
        countsBeforeHearing: Bool = true,
        ping: @escaping @Sendable (_ answered: @escaping @Sendable () -> Void) -> Void,
        silent: @escaping @Sendable () -> Void
    ) {
        let liveness = LivenessDeadline { silentTooLong }
        self.liveness = liveness
        watching = Task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(every))
                guard !Task.isCancelled else { return }
                if liveness.expired(), countsBeforeHearing || liveness.heard {
                    silent()
                    return
                }
                ping { liveness.touch() }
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
        liveness.touch()
    }

    func stop() {
        watching.cancel()
    }
}
