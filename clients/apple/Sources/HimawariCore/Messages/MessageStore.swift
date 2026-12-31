#if canImport(SQLite3)
import Foundation

struct MessageChat: Sendable, Equatable {
    static let groupStyle = 43

    let row: Int64
    let id: String
    let title: String
    let isGroup: Bool
    var addresses: [String]
}

struct MessagePointer: Sendable, Equatable {
    let row: Int64
    let chat: Int64
    let sender: Int64
    let fromMe: Bool
    let date: Int64
}

struct StoredMessage: Sendable, Equatable {
    let pointer: MessagePointer
    let text: String?
    let hasAttachment: Bool
}

final class MessageStore {
    private static let needed: [String: Set<String>] = [
        "message": ["guid", "date", "handle_id", "is_from_me"],
        "chat": ["guid", "style"],
        "handle": ["id"],
        "chat_message_join": ["chat_id", "message_id"],
        "chat_handle_join": ["chat_id", "handle_id"],
    ]
    private static let attachmentMark = "\u{FFFC}"
    static let readAtOnce = 400

    private let database: CatalogDatabase
    private let message: Set<String>
    private let chat: Set<String>
    let countsNanoseconds: Bool

    init(file: URL) throws {
        database = try CatalogDatabase(readingOnly: file)
        for (table, columns) in Self.needed {
            guard columns.isSubset(of: try database.columns(of: table)) else { throw MessageFindingProblem.unreadable.failure }
        }
        message = try database.columns(of: "message")
        chat = try database.columns(of: "chat")
        var newest: Int64 = 0
        try database.rows("SELECT IFNULL(MAX(date), 0) FROM message") { newest = CatalogDatabase.whole($0, 0) }
        countsNanoseconds = newest >= MessageSensing.nanosecondsFrom
    }

    func chats() throws -> [Int64: MessageChat] {
        var found: [Int64: MessageChat] = [:]
        let title = chat.contains("display_name") ? "IFNULL(display_name, '')" : "''"
        try database.rows("SELECT ROWID, guid, \(title), style FROM chat") {
            let row = CatalogDatabase.whole($0, 0)
            found[row] = MessageChat(row: row, id: CatalogDatabase.text($0, 1), title: CatalogDatabase.text($0, 2), isGroup: CatalogDatabase.whole($0, 3) == MessageChat.groupStyle, addresses: [])
        }
        try database.rows("SELECT j.chat_id, h.id FROM chat_handle_join j JOIN handle h ON h.ROWID = j.handle_id ORDER BY h.ROWID") {
            found[CatalogDatabase.whole($0, 0)]?.addresses.append(CatalogDatabase.text($0, 1))
        }
        return found
    }

    func senders() throws -> [Int64: String] {
        var found: [Int64: String] = [:]
        try database.rows("SELECT ROWID, id FROM handle") { found[CatalogDatabase.whole($0, 0)] = CatalogDatabase.text($0, 1) }
        return found
    }

    func pointers(from: Date?, to: Date?) throws -> [MessagePointer] {
        var filters = said
        if let from { filters.append("m.date >= \(stamp(from))") }
        if let to { filters.append("m.date < \(stamp(to))") }
        return try pointers(where: filters, order: "m.date DESC, m.ROWID DESC", limit: nil)
    }

    func around(_ pointer: MessagePointer, reach: Int) throws -> [MessagePointer] {
        let here = "j.chat_id = \(pointer.chat)"
        let before = try pointers(where: said + [here, "(m.date < \(pointer.date) OR (m.date = \(pointer.date) AND m.ROWID < \(pointer.row)))"], order: "m.date DESC, m.ROWID DESC", limit: reach)
        let after = try pointers(where: said + [here, "(m.date > \(pointer.date) OR (m.date = \(pointer.date) AND m.ROWID > \(pointer.row)))"], order: "m.date, m.ROWID", limit: reach)
        return before.reversed() + [pointer] + after
    }

    func messages(_ pointers: [MessagePointer]) throws -> [StoredMessage] {
        var found: [Int64: StoredMessage] = [:]
        let byRow = Dictionary(pointers.map { ($0.row, $0) }, uniquingKeysWith: { first, _ in first })
        let text = message.contains("text") ? "text" : "NULL"
        let rich = message.contains("attributedbody") ? "attributedBody" : "NULL"
        let attached = message.contains("cache_has_attachments") ? "cache_has_attachments" : "0"
        for start in stride(from: 0, to: pointers.count, by: Self.readAtOnce) {
            let rows = pointers[start ..< min(start + Self.readAtOnce, pointers.count)].map { String($0.row) }.joined(separator: ",")
            try database.rows("SELECT ROWID, \(text), \(rich), \(attached) FROM message WHERE ROWID IN (\(rows))") {
                guard let pointer = byRow[CatalogDatabase.whole($0, 0)] else { return }
                let plain = CatalogDatabase.text($0, 1)
                let said = plain.isEmpty ? CatalogDatabase.blob($0, 2).flatMap(TypedStreamText.string) : plain
                let words = said?.replacingOccurrences(of: Self.attachmentMark, with: "").trimmingCharacters(in: .whitespacesAndNewlines)
                found[pointer.row] = StoredMessage(pointer: pointer, text: words.flatMap { $0.isEmpty ? nil : $0 }, hasAttachment: CatalogDatabase.whole($0, 3) != 0)
            }
        }
        return pointers.compactMap { found[$0.row] }
    }

    func date(_ pointer: MessagePointer) -> Date { MessageSensing.date(pointer.date) }

    private var said: [String] {
        var filters: [String] = []
        if message.contains("item_type") { filters.append("IFNULL(m.item_type, 0) = 0") }
        if message.contains("associated_message_type") { filters.append("IFNULL(m.associated_message_type, 0) = 0") }
        return filters
    }

    private func pointers(where filters: [String], order: String, limit: Int?) throws -> [MessagePointer] {
        var found: [MessagePointer] = []
        let condition = filters.isEmpty ? "" : "WHERE " + filters.joined(separator: " AND ")
        let end = limit.map { " LIMIT \($0)" } ?? ""
        try database.rows("SELECT m.ROWID, j.chat_id, IFNULL(m.handle_id, 0), m.is_from_me, m.date FROM message m JOIN chat_message_join j ON j.message_id = m.ROWID \(condition) ORDER BY \(order)\(end)") {
            found.append(MessagePointer(
                row: CatalogDatabase.whole($0, 0), chat: CatalogDatabase.whole($0, 1), sender: CatalogDatabase.whole($0, 2),
                fromMe: CatalogDatabase.whole($0, 3) != 0, date: CatalogDatabase.whole($0, 4)
            ))
        }
        return found
    }

    private func stamp(_ date: Date) -> Int64 {
        let seconds = date.timeIntervalSinceReferenceDate
        return Int64(countsNanoseconds ? seconds * 1_000_000_000 : seconds)
    }
}
#endif
