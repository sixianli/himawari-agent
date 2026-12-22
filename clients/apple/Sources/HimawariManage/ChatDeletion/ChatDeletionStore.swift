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

    enum Mentions: Equatable {
        case looking
        case unreachable
        case found([ChatMention])
    }

    enum Problem: Equatable {
        case failed
        case notCounted
        case stillRunning
    }

    let pick: ChatDeletionPick
    var forgetsMemories = true
    var deletesFiles = true
    private(set) var phase: Phase = .loading
    private(set) var mentions: Mentions = .looking
    private(set) var picked: Set<String> = []
    private(set) var counting = false
    private(set) var deleting = false
    var problem: Problem?

    @ObservationIgnored private let client: ChatDeletionClient
    @ObservationIgnored private let wait: @Sendable () async throws -> Void

    init(pick: ChatDeletionPick, client: ChatDeletionClient, wait: @escaping @Sendable () async throws -> Void = { try await Task.sleep(for: .seconds(2)) }) {
        self.pick = pick
        self.client = client
        self.wait = wait
    }

    var rounds: Int {
        if case .ready(let preview) = phase { return preview.rounds }
        return switch pick {
        case .rounds(let pick): pick.messageIds.count
        case .days(let pick): pick.rounds
        case .offered(let pick): pick.offered.messageIds.count
        }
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

    func findMentions() async {
        mentions = .looking
        do {
            mentions = .found(try await client.mentions(pick))
        } catch where !Task.isCancelled {
            mentions = .unreachable
        } catch {}
    }

    func toggle(_ mention: ChatMention) async {
        guard case .ready = phase, !counting, !deleting else { return }
        counting = true
        defer { counting = false }
        problem = nil
        let before = picked
        picked.formSymmetricDifference([mention.id])
        do {
            phase = .ready(try await client.preview(pick, with: pickedMentions))
        } catch {
            picked = before
            if ManageGateway.wasAsked(error) { problem = .notCounted }
        }
    }

    private var pickedMentions: [ChatMention] {
        guard case .found(let mentions) = mentions else { return [] }
        return mentions.filter { picked.contains($0.id) }
    }

    func delete(reason: String) async -> Int? {
        guard case .ready(let preview) = phase, !deleting, !counting else { return nil }
        deleting = true
        defer { deleting = false }
        problem = nil
        do {
            try await client.delete(pick, with: pickedMentions, forgetMemories: forgetsMemories, deleteFiles: deletesFiles, reason: reason)
            return preview.rounds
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
