import Foundation
import HimawariCore
import Observation

@MainActor
@Observable
public final class MainThreadLookup {
    public static let rememberedName = "main-thread-id"

    public private(set) var threadId: String?
    @ObservationIgnored private let locate: @MainActor () async throws -> String
    @ObservationIgnored private let store: LocalStore?
    @ObservationIgnored private var confirmed = false

    public init(store: LocalStore? = nil, locate: @escaping @MainActor () async throws -> String) {
        self.locate = locate
        self.store = store
        threadId = store.flatMap(Self.remembered)
    }

    public static func remembered(in store: LocalStore) -> String? {
        store.read(rememberedName).flatMap { String(data: $0, encoding: .utf8) }.flatMap { $0.isEmpty ? nil : $0 }
    }

    public convenience init(locator: MainThreadLocator, store: LocalStore?) {
        self.init(store: store) { try await locator.mainThreadId() }
    }

    public func keepLooking(wait: (TimeInterval) async throws -> Void = { try await Task.sleep(for: .seconds($0)) }) async {
        guard !confirmed else { return }
        await ReadRetry.keepTrying(wait: wait) { await lookOnce() }
    }

    private func lookOnce() async -> Bool {
        guard let found = try? await locate() else { return false }
        confirmed = true
        if threadId != found {
            threadId = found
            try? store?.write(Self.rememberedName, Data(found.utf8))
        }
        return true
    }
}
