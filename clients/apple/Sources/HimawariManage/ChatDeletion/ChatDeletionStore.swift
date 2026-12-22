import Foundation
import HimawariCore
import Observation

@MainActor
@Observable
final class ChatDeletionStore {
    enum Phase: Equatable {
        case loading
        case unreachable
        case gone
        case ready(ChatDeletionPreview)
    }

    enum Problem: Equatable {
        case failed
        case stillRunning
    }

    let pick: ChatRoundPick
    var forgetsMemories = true
    var deletesFiles = true
    private(set) var phase: Phase = .loading
    private(set) var deleting = false
    var problem: Problem?

    @ObservationIgnored private let client: ChatDeletionClient
    @ObservationIgnored private let wait: @Sendable () async throws -> Void

    init(pick: ChatRoundPick, client: ChatDeletionClient, wait: @escaping @Sendable () async throws -> Void = { try await Task.sleep(for: .seconds(2)) }) {
        self.pick = pick
        self.client = client
        self.wait = wait
    }

    var rounds: Int {
        if case .ready(let preview) = phase { return preview.rounds }
        return pick.messageIds.count
    }

    func load() async {
        while !Task.isCancelled {
            do {
                phase = .ready(try await client.preview(pick))
                return
            } catch ManageGatewayError.rejected(let status, _, _) where status == 404 {
                phase = .gone
                return
            } catch {
                if Task.isCancelled { return }
                phase = .unreachable
            }
            guard (try? await wait()) != nil else { return }
        }
    }

    func delete(reason: String) async -> DeletedRounds? {
        guard case .ready(let preview) = phase, !deleting else { return nil }
        deleting = true
        defer { deleting = false }
        problem = nil
        do {
            try await client.delete(pick, forgetMemories: forgetsMemories, deleteFiles: deletesFiles, reason: reason)
            return DeletedRounds(pick: pick, rounds: preview.rounds)
        } catch ManageGatewayError.rejected(let status, _, _) where status == 404 {
            phase = .gone
        } catch ManageGatewayError.rejected(_, _, let reason) where reason == ChatDeletionClient.roundStillRunning {
            problem = .stillRunning
        } catch where ManageGateway.wasAsked(error) {
            problem = .failed
        } catch {}
        return nil
    }
}
