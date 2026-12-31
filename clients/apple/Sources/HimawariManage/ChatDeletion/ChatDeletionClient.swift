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

    func days() async throws -> ChatDays {
        try await gateway.snapshot(.v2, "chat.deletion.days.read", as: ChatDays.self)
    }

    func preview(_ pick: ChatDeletionPick, with mentions: [ChatMention] = []) async throws -> ChatDeletionPreview {
        try await gateway.snapshot(.v2, "chat.deletion.preview.read", payload: ["rounds": Self.rounds(pick, with: mentions)], as: ChatDeletionPreview.self)
    }

    func mentions(_ pick: ChatDeletionPick) async throws -> [ChatMention] {
        struct Found: Decodable, Sendable { let mentions: [ChatMention] }
        return try await gateway.snapshot(.v2, "chat.deletion.mentions.read", payload: ["rounds": Self.rounds(pick, with: [])], as: Found.self).mentions
    }

    private static func rounds(_ pick: ChatDeletionPick, with mentions: [ChatMention]) -> JSONValue {
        let later = mentions.flatMap(\.messageIds)
        let texts = { (values: [String]) in JSONValue.array(values.map { .string($0) }) }
        let days = { (dates: [String], timeZone: String, until: String) in
            JSONValue.object(["dates": texts(dates), "timeZone": .string(timeZone), "until": .string(until)])
        }
        let messageIds = texts(pick.messageIds + later)
        return switch pick {
        case .rounds(let pick):
            .object(["threadId": .string(pick.threadId), "messageIds": messageIds, "days": .null])
        case .days(let pick):
            .object(["threadId": .null, "messageIds": messageIds, "days": days(pick.dates, pick.timeZone, pick.until)])
        case .offered(let pick):
            .object([
                "threadId": pick.offered.threadId.map { .string($0) } ?? .null,
                "messageIds": messageIds,
                "days": pick.offered.days.map { days($0.dates, $0.timeZone, $0.until) } ?? .null,
            ])
        }
    }

    func delete(_ pick: ChatDeletionPick, with mentions: [ChatMention] = [], forgetMemories: Bool, deleteFiles: Bool, reason: String) async throws {
        _ = try await gateway.command(
            .v2,
            "chat.deletion.delete",
            payload: [
                "deletionId": .string(pick.id),
                "rounds": Self.rounds(pick, with: mentions),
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
        struct Trash: Decodable, Sendable { let deletions: [TrashedChat] }
        return try await gateway.snapshot(.v2, "chat.deletion.trash.read", as: Trash.self).deletions
    }
}
