import Foundation
import HimawariCore
import Observation

@MainActor
@Observable
final class ChatTrashStore {
    enum Phase: Equatable {
        case loading
        case unreachable
        case loaded
    }

    private(set) var phase: Phase = .loading
    private(set) var deletions: [TrashedChat] = []
    private(set) var working = false
    var failed = false

    @ObservationIgnored private let client: ChatDeletionClient
    @ObservationIgnored private let wait: @Sendable () async throws -> Void

    init(client: ChatDeletionClient, wait: @escaping @Sendable () async throws -> Void = { try await Task.sleep(for: .seconds(2)) }) {
        self.client = client
        self.wait = wait
    }

    func load() async {
        while !Task.isCancelled {
            if await read() { return }
            guard (try? await wait()) != nil else { return }
        }
    }

    func restore(_ chat: TrashedChat) async -> Bool {
        await settle { try await self.client.restore(chat.deletionId) }
    }

    func purge(_ chat: TrashedChat, reason: String) async -> Bool {
        await settle { try await self.client.purge(chat.deletionId, reason: reason) }
    }

    private func read() async -> Bool {
        do {
            deletions = try await client.trash()
            phase = .loaded
            return true
        } catch {
            if !Task.isCancelled, phase != .loaded { phase = .unreachable }
            return phase == .loaded
        }
    }

    private func settle(_ change: () async throws -> Void) async -> Bool {
        guard !working else { return false }
        working = true
        defer { working = false }
        do {
            try await change()
        } catch where ManageGateway.wasAsked(error) {
            failed = true
            _ = await read()
            return false
        } catch {
            return false
        }
        _ = await read()
        return true
    }
}
