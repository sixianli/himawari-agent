#if DEBUG
import Foundation
import HimawariCore

extension ChatDeletionClient {
    public static func demo() -> ChatDeletionClient {
        ChatDeletionClient(gateway: ManageDemo.gateway())
    }
}

struct ManageDemoChatDeletions: Sendable {
    private struct Round: Encodable {
        let deletionId: String
        let threadId: String
        let rounds: Int
        let memories: Int
        let files: Int
        let saidFrom: String
        let saidUntil: String
        let deletedAt: String
        let purgeAt: String
    }

    private static let trashDays = 7
    private var trash: [Round]

    init() {
        trash = [
            Self.round("chat-deletion:AAAAAAAAAAAAAAAAAAAAAA", rounds: 2, memories: 2, files: 1, saidDaysAgo: 1, deletedHoursAgo: 1),
            Self.round("chat-deletion:BBBBBBBBBBBBBBBBBBBBBB", rounds: 5, memories: 0, files: 0, saidDaysAgo: 9, deletedHoursAgo: 73),
        ]
    }

    init(trash: [Never]) {
        self.trash = []
    }

    static func newest() -> TrashedChat {
        let data = try! JSONEncoder().encode(ManageDemoChatDeletions().trash[0])
        return try! JSONDecoder().decode(TrashedChat.self, from: data)
    }

    mutating func answer(_ type: String, _ payload: [String: JSONValue]) -> String? {
        guard type.hasPrefix("chat.deletion.") else { return nil }
        let deletionId = Self.text(payload["deletionId"])
        let rounds = if case .array(let ids)? = payload["messageIds"] { ids.count } else { 0 }
        switch type {
        case "chat.deletion.preview.read":
            return #"{"payload":{"threadId":"demo","messageIds":[],"rounds":\#(rounds),"running":false,"memories":[{"memoryId":"m1","text":"周五去大阪见田中"},{"memoryId":"m2","text":"不喜欢太早的新干线"}],"files":[{"name":"大阪行程.pdf","kind":"document","sizeBytes":48213}],"kept":[{"kind":"reminder","text":"周五 8:50 出门"}],"trashDays":\#(Self.trashDays),"generatedAt":"\#(Self.iso(Date()))"}}"#
        case "chat.deletion.mentions.read":
            return #"{"payload":{"threadId":"demo","messageIds":[],"mentions":[{"threadId":"demo","messageIds":["demo-mention"],"saidAt":"\#(Self.iso(Date()))","quote":"大阪那趟改成周六去了"}],"generatedAt":"\#(Self.iso(Date()))"}}"#
        case "chat.deletion.trash.read":
            let list = (try? JSONEncoder().encode(trash)).map { String(decoding: $0, as: UTF8.self) } ?? "[]"
            return #"{"payload":{"deletions":\#(list),"generatedAt":"\#(Self.iso(Date()))"}}"#
        case "chat.deletion.delete":
            trash.insert(Self.round(deletionId, rounds: rounds, memories: 2, files: 1, saidDaysAgo: 0, deletedHoursAgo: 0), at: 0)
        default:
            trash.removeAll { $0.deletionId == deletionId }
        }
        return #"{"resultRef":"\#(deletionId)","replayed":false}"#
    }

    private static func text(_ value: JSONValue?) -> String {
        if case .string(let text)? = value { text } else { "" }
    }

    private static func iso(_ date: Date) -> String {
        date.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
    }

    private static func round(_ id: String, rounds: Int, memories: Int, files: Int, saidDaysAgo: Double, deletedHoursAgo: Double) -> Round {
        let day: TimeInterval = 86_400
        let deleted = Date().addingTimeInterval(-deletedHoursAgo * 3600)
        let said = iso(deleted.addingTimeInterval(-saidDaysAgo * day))
        return Round(deletionId: id, threadId: "thread-demo", rounds: rounds, memories: memories, files: files, saidFrom: said, saidUntil: said, deletedAt: iso(deleted), purgeAt: iso(deleted.addingTimeInterval(Double(trashDays) * day)))
    }
}
#endif
