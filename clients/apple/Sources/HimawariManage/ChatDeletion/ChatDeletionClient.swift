import Foundation
import HimawariCore

public struct ChatDeletionClient: Sendable {
    static let roundStillRunning = "CHAT_DELETION_ROUND_RUNNING"

    private let gateway: ManageGateway

    public init(api: DeviceAPI, confirmKey: DeviceKeySigner) {
        gateway = ManageGateway(transport: SignedDeviceTransport(http: api.http, confirmKey: confirmKey))
    }

    init(gateway: ManageGateway) {
        self.gateway = gateway
    }

    func preview(_ pick: ChatRoundPick, with mentions: [ChatMention] = []) async throws -> ChatDeletionPreview {
        let data = try await gateway.read(.v2, "chat.deletion.preview.read", payload: .object(Self.rounds(pick, with: mentions)))
        return try JSONDecoder().decode(Snapshot<ChatDeletionPreview>.self, from: data).payload
    }

    func mentions(_ pick: ChatRoundPick) async throws -> [ChatMention] {
        struct Found: Decodable { let mentions: [ChatMention] }
        let data = try await gateway.read(.v2, "chat.deletion.mentions.read", payload: .object(Self.rounds(pick, with: [])))
        return try JSONDecoder().decode(Snapshot<Found>.self, from: data).payload.mentions
    }

    private static func rounds(_ pick: ChatRoundPick, with mentions: [ChatMention]) -> [String: JSONValue] {
        [
            "threadId": .string(pick.threadId),
            "messageIds": .array((pick.messageIds + mentions.flatMap(\.messageIds)).map { .string($0) }),
        ]
    }

    func delete(_ pick: ChatRoundPick, with mentions: [ChatMention] = [], forgetMemories: Bool, deleteFiles: Bool, reason: String) async throws {
        _ = try await gateway.command(
            .v2,
            "chat.deletion.delete",
            payload: .object(Self.rounds(pick, with: mentions).merging([
                "deletionId": .string(pick.id),
                "forgetMemories": .bool(forgetMemories),
                "deleteFiles": .bool(deleteFiles),
            ]) { $1 }),
            options: ManageCommandOptions(risk: "medium", confirmReason: reason)
        )
    }

    public func restore(_ deletionId: String) async throws {
        _ = try await gateway.command(
            .v2,
            "chat.deletion.restore",
            payload: ["deletionId": .string(deletionId)],
            options: ManageCommandOptions(confirmReason: "")
        )
    }

    func purge(_ deletionId: String, reason: String) async throws {
        _ = try await gateway.command(
            .v2,
            "chat.deletion.purge",
            payload: ["deletionId": .string(deletionId)],
            options: ManageCommandOptions(risk: "medium", confirmReason: reason)
        )
    }

    func trash() async throws -> [TrashedChat] {
        struct Trash: Decodable { let deletions: [TrashedChat] }
        let data = try await gateway.read(.v2, "chat.deletion.trash.read")
        return try JSONDecoder().decode(Snapshot<Trash>.self, from: data).payload.deletions
    }
}
