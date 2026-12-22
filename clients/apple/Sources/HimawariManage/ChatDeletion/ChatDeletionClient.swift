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

    func preview(_ pick: ChatRoundPick) async throws -> ChatDeletionPreview {
        let data = try await gateway.read(.v2, "chat.deletion.preview.read", payload: [
            "threadId": .string(pick.threadId),
            "messageIds": .array(pick.messageIds.map { .string($0) }),
        ])
        return try JSONDecoder().decode(Snapshot<ChatDeletionPreview>.self, from: data).payload
    }

    func delete(_ pick: ChatRoundPick, forgetMemories: Bool, deleteFiles: Bool, reason: String) async throws {
        _ = try await gateway.command(
            .v2,
            "chat.deletion.delete",
            payload: [
                "deletionId": .string(pick.id),
                "threadId": .string(pick.threadId),
                "messageIds": .array(pick.messageIds.map { .string($0) }),
                "forgetMemories": .bool(forgetMemories),
                "deleteFiles": .bool(deleteFiles),
            ],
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
