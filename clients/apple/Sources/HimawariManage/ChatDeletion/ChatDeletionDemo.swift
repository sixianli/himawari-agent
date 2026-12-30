#if DEBUG
import Foundation
import HimawariCore

extension ChatDeletionClient {
    public static func demo() -> ChatDeletionClient {
        ChatDeletionClient(gateway: ManageDemo.gateway())
    }

    public static func demoRealLength() -> ChatDeletionClient {
        ChatDeletionClient(gateway: ManageDemo.gateway(chatDeletions: .realLength()))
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
    private struct Day: Encodable {
        let date: String
        let rounds: Int
    }

    private var trash: [Round]
    private var realLength = false
    private var days: [Day] = [0: 4, 1: 9, 2: 6, 3: 12, 4: 3, 5: 8].map { ago, rounds in
        Day(date: day(ago), rounds: rounds)
    }.sorted { $0.date > $1.date }

    init() {
        trash = [
            Self.round("chat-deletion:AAAAAAAAAAAAAAAAAAAAAA", rounds: 2, memories: 2, files: 1, saidDaysAgo: 1, deletedHoursAgo: 1),
            Self.round("chat-deletion:BBBBBBBBBBBBBBBBBBBBBB", rounds: 5, memories: 0, files: 0, saidDaysAgo: 9, deletedHoursAgo: 73),
        ]
    }

    init(trash: [Never]) {
        self.trash = []
        days = []
    }

    static func realLength() -> ManageDemoChatDeletions {
        var demo = ManageDemoChatDeletions()
        demo.realLength = true
        demo.trash = [
            round("chat-deletion:CCCCCCCCCCCCCCCCCCCCCC", rounds: 1, memories: 5, files: 2, saidDaysAgo: 1, deletedHoursAgo: 1),
            round("chat-deletion:DDDDDDDDDDDDDDDDDDDDDD", rounds: 1, memories: 0, files: 0, saidDaysAgo: 1, deletedHoursAgo: 1.4),
            round("chat-deletion:EEEEEEEEEEEEEEEEEEEEEE", rounds: 23, memories: 14, files: 6, saidDaysAgo: 4, deletedHoursAgo: 73),
        ]
        return demo
    }

    private static func realLengthPreview(rounds: Int) -> String {
        let memories = [
            "下周末带爸妈去箱根住一晚，三个人预算 9 万日元以内",
            "爸爸膝盖不好，出门尽量不爬坡、不走长楼梯",
            "妈妈不吃生鱼片，订温泉旅馆要提前说",
            "周末中午的豆腐料理店只能网上排号，当天 10:00 开始放号",
            "坐浪漫特快喜欢选右边靠窗的位子",
        ].enumerated().map { #"{"memoryId":"r\#($0.offset)","text":"\#($0.element)"}"# }.joined(separator: ",")
        return #"{"payload":{"rounds":\#(rounds),"running":false,"memories":[\#(memories)],"files":[{"name":"箱根两天一晚的安排和要提前订的东西.md","kind":"text","sizeBytes":6144},{"name":"IMG_4821.HEIC","kind":"image","sizeBytes":2411724}],"kept":[{"kind":"reminder","text":"周三 20:00 定强罗的旅馆"},{"kind":"reminder","text":"周六 10:00 给豆腐料理排号"},{"kind":"rule","text":"订旅馆前先问我"}],"trashDays":\#(trashDays),"generatedAt":"\#(iso(Date()))"}}"#
    }

    private static func realLengthMentions() -> String {
        let quotes = [
            "强罗那家旅馆你帮我改成三个人一间，爸妈说想睡榻榻米，早饭要 8 点以后的",
            "箱根回来那天如果下雨，缆车停了怎么走，帮我想个备用的路线",
            "上次说的豆腐料理排到号了吗",
        ].enumerated().map { #"{"threadId":"demo","messageIds":["demo-mention-\#($0.offset)"],"saidAt":"\#(iso(Date().addingTimeInterval(-3_600 * Double($0.offset * 9))))","quote":"\#($0.element)"}"# }.joined(separator: ",")
        return #"{"payload":{"mentions":[\#(quotes)],"generatedAt":"\#(iso(Date()))"}}"#
    }

    static func newest() -> TrashedChat {
        let data = try! JSONEncoder().encode(ManageDemoChatDeletions().trash[0])
        return try! JSONDecoder().decode(TrashedChat.self, from: data)
    }

    mutating func answer(_ type: String, _ payload: [String: JSONValue]) -> String? {
        guard type.hasPrefix("chat.deletion.") else { return nil }
        let deletionId = Self.text(payload["deletionId"])
        let rounds = chosen(payload["rounds"])
        switch type {
        case "chat.deletion.days.read":
            let list = (try? JSONEncoder().encode(days)).map { String(decoding: $0, as: UTF8.self) } ?? "[]"
            return #"{"payload":{"days":\#(list),"timeZone":"\#(TimeZone.current.identifier)","generatedAt":"\#(Self.iso(Date()))"}}"#
        case "chat.deletion.preview.read" where realLength:
            return Self.realLengthPreview(rounds: rounds)
        case "chat.deletion.mentions.read" where realLength:
            return Self.realLengthMentions()
        case "chat.deletion.preview.read":
            return #"{"payload":{"rounds":\#(rounds),"running":false,"memories":[{"memoryId":"m1","text":"周五去大阪见田中"},{"memoryId":"m2","text":"不喜欢太早的新干线"}],"files":[{"name":"大阪行程.pdf","kind":"document","sizeBytes":48213}],"kept":[{"kind":"reminder","text":"周五 8:50 出门"}],"trashDays":\#(Self.trashDays),"generatedAt":"\#(Self.iso(Date()))"}}"#
        case "chat.deletion.mentions.read":
            return #"{"payload":{"mentions":[{"threadId":"demo","messageIds":["demo-mention"],"saidAt":"\#(Self.iso(Date()))","quote":"大阪那趟改成周六去了"}],"generatedAt":"\#(Self.iso(Date()))"}}"#
        case "chat.deletion.trash.read":
            let list = (try? JSONEncoder().encode(trash)).map { String(decoding: $0, as: UTF8.self) } ?? "[]"
            return #"{"payload":{"deletions":\#(list),"generatedAt":"\#(Self.iso(Date()))"}}"#
        case "chat.deletion.delete":
            trash.insert(Self.round(deletionId, rounds: rounds, memories: 2, files: 1, saidDaysAgo: 0, deletedHoursAgo: 0), at: 0)
            days.removeAll { Self.dates(payload["rounds"]).contains($0.date) }
        default:
            trash.removeAll { $0.deletionId == deletionId }
        }
        return #"{"resultRef":"\#(deletionId)","replayed":false}"#
    }

    private func chosen(_ rounds: JSONValue?) -> Int {
        guard case .object(let rounds)? = rounds else { return 0 }
        let messages = if case .array(let ids)? = rounds["messageIds"] { ids.count } else { 0 }
        let dates = Self.dates(.object(rounds))
        return messages + days.filter { dates.contains($0.date) }.reduce(0) { $0 + $1.rounds }
    }

    private static func dates(_ rounds: JSONValue?) -> Set<String> {
        guard case .object(let rounds)? = rounds, case .object(let days)? = rounds["days"], case .array(let dates)? = days["dates"] else { return [] }
        return Set(dates.map { text($0) })
    }

    private static func day(_ ago: Int) -> String {
        let date = Calendar.current.date(byAdding: .day, value: -ago, to: Date()) ?? Date()
        return date.formatted(Date.ISO8601FormatStyle(timeZone: .current).year().month().day())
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
