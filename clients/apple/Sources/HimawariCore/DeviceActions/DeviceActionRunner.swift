import Foundation

@MainActor
public final class DeviceActionRunner {
    private let executor: DeviceActionExecutor
    private let settled: @MainActor @Sendable () async -> Void
    private var settling: Task<Void, Never>?

    public init(executor: DeviceActionExecutor, settled: @escaping @MainActor @Sendable () async -> Void) {
        self.executor = executor
        self.settled = settled
    }

    public func signal() {
        Task { [executor, weak self] in
            await executor.run()
            self?.settle()
        }
    }

    private func settle() {
        settling?.cancel()
        settling = Task { [settled] in await settled() }
    }
}
