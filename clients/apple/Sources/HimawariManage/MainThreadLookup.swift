import Foundation
import HimawariCore
import Observation

@MainActor
@Observable
public final class MainThreadLookup {
    public private(set) var threadId: String?
    public private(set) var failed = false
    @ObservationIgnored private let locate: @MainActor () async throws -> String

    public init(locate: @escaping @MainActor () async throws -> String) {
        self.locate = locate
    }

    public convenience init(locator: MainThreadLocator) {
        self.init { try await locator.mainThreadId() }
    }

    public func keepLooking(wait: (TimeInterval) async throws -> Void = { try await Task.sleep(for: .seconds($0)) }) async {
        guard threadId == nil else { return }
        failed = false
        await ReadRetry.keepTrying(wait: wait) { await lookOnce() }
    }

    private func lookOnce() async -> Bool {
        do {
            threadId = try await locate()
            failed = false
            return true
        } catch {
            if !Task.isCancelled { failed = true }
            return false
        }
    }
}
