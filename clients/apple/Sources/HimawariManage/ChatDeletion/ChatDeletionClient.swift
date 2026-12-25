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
        let data = try await gateway.read(.v2, "chat.deletion.days.read")
        return try JSONDecoder().decode(Snapshot<ChatDays>.self, from: data).payload
    }

    func preview(_ pick: ChatDeletionPick, with mentions: [ChatMention] = []) async throws -> ChatDeletionPreview {
        let data = try await gateway.read(.v2, "chat.deletion.preview.read", payload: ["rounds": Self.rounds(pick, with: mentions)])
        return try JSONDecoder().decode(Snapshot<ChatDeletionPreview>.self, from: data).payload
    }

    func mentions(_ pick: ChatDeletionPick) async throws -> [ChatMention] {
        struct Found: Decodable { let mentions: [ChatMention] }
        let data = try await gateway.read(.v2, "chat.deletion.mentions.read", payload: ["rounds": Self.rounds(pick, with: [])])
        return try JSONDecoder().decode(Snapshot<Found>.self, from: data).payload.mentions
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
        struct Trash: Decodable { let deletions: [TrashedChat] }
        let data = try await gateway.read(.v2, "chat.deletion.trash.read")
        return try JSONDecoder().decode(Snapshot<Trash>.self, from: data).payload.deletions
    }
}
