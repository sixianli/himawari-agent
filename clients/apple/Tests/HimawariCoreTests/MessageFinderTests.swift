#if canImport(SQLite3)
import Foundation
@testable import HimawariCore
import SQLite3
import Testing

private final class MessagesFile {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("chat-\(UUID().uuidString).db")
    private var handle: OpaquePointer?

    init(columns: String = "text TEXT, attributedBody BLOB, item_type INTEGER DEFAULT 0, associated_message_type INTEGER DEFAULT 0, cache_has_attachments INTEGER DEFAULT 0") {
        sqlite3_open(url.path, &handle)
        run("CREATE TABLE message (ROWID INTEGER PRIMARY KEY, guid TEXT, date INTEGER, handle_id INTEGER, is_from_me INTEGER, service TEXT, is_read INTEGER DEFAULT 0, \(columns))")
        run("CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, guid TEXT, style INTEGER, display_name TEXT)")
        run("CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT)")
        run("CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER)")
        run("CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER)")
    }

    deinit {
        sqlite3_close(handle)
        try? FileManager.default.removeItem(at: url)
    }

    func run(_ sql: String) {
        let result = sqlite3_exec(handle, sql, nil, nil, nil)
        precondition(result == SQLITE_OK, String(cString: sqlite3_errmsg(handle)))
    }

    func chat(_ row: Int, group: Bool = false, title: String = "", with handles: [Int]) {
        run("INSERT INTO chat VALUES (\(row), 'chat-\(row)', \(group ? 43 : 45), '\(title)')")
        for handle in handles { run("INSERT INTO chat_handle_join VALUES (\(row), \(handle))") }
    }

    func say(_ row: Int, chat: Int, from handle: Int?, at date: String, _ text: String?, attachment: Bool = false, extra: String = "") {
        let stamp = Int64(DeviceActionTime.localDate(date)!.timeIntervalSinceReferenceDate) * 1_000_000_000
        let said = text.map { "'\($0)'" } ?? "NULL"
        run("INSERT INTO message (ROWID, guid, date, handle_id, is_from_me, service, text, cache_has_attachments) VALUES (\(row), 'm\(row)', \(stamp), \(handle ?? 0), \(handle == nil ? 1 : 0), 'iMessage', \(said), \(attachment ? 1 : 0))")
        run("INSERT INTO chat_message_join VALUES (\(chat), \(row))")
        if !extra.isEmpty { run("UPDATE message SET \(extra) WHERE ROWID = \(row)") }
    }
}

@Suite struct MessageFinderTests {
    private let landlord = MessagePeople([
        MessagePeople.Person(names: ["王子的房东", "Tanaka Ken"], addresses: ["090-1234-5678", "ken@example.com"]),
        MessagePeople.Person(names: ["小林"], addresses: ["+81 80 1111 2222"]),
    ])

    private func library() -> MessagesFile {
        let file = MessagesFile()
        file.run("INSERT INTO handle VALUES (1, '+819012345678'), (2, '+818011112222'), (3, 'Yamato')")
        file.chat(1, with: [1])
        file.chat(2, group: true, title: "搬家小队", with: [1, 2])
        file.chat(3, with: [3])
        file.say(1, chat: 1, from: 1, at: "2026-11-02T10:00", "你好")
        file.say(2, chat: 1, from: nil, at: "2026-11-02T10:01", "您几点方便")
        file.say(3, chat: 1, from: 1, at: "2026-11-02T10:02", "周六下午三点到")
        file.say(4, chat: 1, from: nil, at: "2026-11-02T10:03", "好的")
        file.say(5, chat: 1, from: 1, at: "2026-11-02T10:04", "记得带印章")
        file.say(6, chat: 1, from: nil, at: "2026-11-02T10:05", "知道了")
        file.say(7, chat: 1, from: 1, at: "2026-11-02T10:06", "再见")
        file.say(8, chat: 2, from: 2, at: "2026-11-20T09:00", "车下午到")
        file.say(9, chat: 2, from: 1, at: "2026-11-20T09:05", "我也去")
        file.say(10, chat: 3, from: 3, at: "2026-12-28T08:00", "取件号 8841，宅配柜 3 号")
        return file
    }

    private func question(_ args: JSONObject) throws -> MessageQuestion {
        try MessageQuestion(DeviceActionArguments(args))
    }

    private func find(_ file: MessagesFile, _ args: JSONObject, people: MessagePeople? = nil, limits: MessageFinder.Limits = .init(), within: Int? = nil) throws -> Answer {
        let known = people ?? landlord
        let found = try MessageFinder(file: file.url, people: { known }, limits: limits).find(question(args), within: within)
        return try JSONDecoder().decode(Answer.self, from: JSONEncoder().encode(found))
    }

    struct Answer: Decodable {
        struct Line: Decodable {
            let at: String
            let from: String?
            let fromMe: Bool?
            let text: String?
            let hit: Bool?
            let attachment: Bool?
            let cut: Bool?
        }

        struct Passage: Decodable {
            let chatId: String
            let group: Bool
            let name: String?
            let with: [String]
            let lines: [Line]
        }

        let passages: [Passage]
        let found: Int
        let truncated: Bool
        let searchedBackTo: String?
        let namesUnavailable: Bool?
        let peopleNotFound: [String]?
    }

    @Test func aWordFindsTheMessageWithTheLinesAroundIt() throws {
        let answer = try find(library(), ["words": .strings(["三点"])])
        #expect(answer.found == 1)
        let passage = try #require(answer.passages.first)
        #expect(!passage.group)
        #expect(passage.with == ["王子的房东"])
        #expect(passage.lines.map(\.text) == ["你好", "您几点方便", "周六下午三点到", "好的", "记得带印章", "知道了"])
        #expect(passage.lines.filter { $0.hit == true }.map(\.text) == ["周六下午三点到"])
        #expect(passage.lines[1].fromMe == true)
        #expect(passage.lines[2].from == "王子的房东")
        #expect(passage.lines[2].at == "2026-11-02T10:02")
    }

    @Test func aWordNobodySaidFindsNothingAndSaysTheWholeLibraryWasRead() throws {
        let answer = try find(library(), ["words": .strings(["滑雪"])])
        #expect(answer.found == 0)
        #expect(answer.passages.isEmpty)
        #expect(answer.searchedBackTo == nil)
    }

    @Test func aPersonIsFoundByTheirContactNameAcrossNumberFormats() throws {
        let answer = try find(library(), ["people": .strings(["房东"])])
        #expect(answer.passages.map(\.chatId) == ["chat-2", "chat-1"])
        #expect(answer.passages[0].name == "搬家小队")
        #expect(answer.passages[0].group)
        #expect(answer.passages[0].lines.map(\.text) == ["我也去"])
        #expect(answer.passages[1].lines.count == 7)
        #expect(answer.passages[1].lines.map(\.at) == answer.passages[1].lines.map(\.at).sorted())
    }

    @Test func aGroupIsFoundByItsName() throws {
        let answer = try find(library(), ["people": .strings(["搬家"])])
        #expect(answer.passages.map(\.chatId) == ["chat-2"])
        #expect(answer.passages[0].lines.map(\.from) == ["小林", "王子的房东"])
    }

    @Test func aPersonWithNoMessagesIsNamedAsNotFoundInsteadOfReturningEveryone() throws {
        let answer = try find(library(), ["people": .strings(["妈妈"])])
        #expect(answer.passages.isEmpty)
        #expect(answer.peopleNotFound == ["妈妈"])
    }

    @Test func withoutContactsNumbersStillWorkAndTheMissingNamesAreSaid() throws {
        let answer = try find(library(), ["people": .strings(["09012345678"])], people: .unknown)
        #expect(answer.namesUnavailable == true)
        #expect(answer.passages.last?.with == ["+819012345678"])
    }

    @Test func datesLimitWhatIsRead() throws {
        let answer = try find(library(), ["from": .string("2026-11-20T00:00"), "to": .string("2026-11-20T23:59")])
        #expect(answer.passages.map(\.chatId) == ["chat-2"])
        #expect(answer.found == 2)
        #expect(throws: DeviceActionFailure.self) { try question(["from": .string("2026-11-21T00:00"), "to": .string("2026-11-20T00:00")]) }
    }

    @Test func oneConversationCanBeReadFurtherBack() throws {
        var limits = MessageFinder.Limits()
        limits.linesAtOnce = 3
        let newest = try find(library(), ["chatId": .string("chat-1")], limits: limits)
        #expect(newest.passages[0].lines.map(\.text) == ["记得带印章", "知道了", "再见"])
        let earlier = try find(library(), ["chatId": .string("chat-1"), "skip": .number(3)], limits: limits)
        #expect(earlier.passages[0].lines.map(\.text) == ["您几点方便", "周六下午三点到", "好的"])
        #expect(throws: DeviceActionFailure.self) { try find(library(), ["chatId": .string("gone")]) }
    }

    @Test func aFormattedBodyIsReadWhenThePlainTextIsEmpty() throws {
        let file = library()
        let body = TypedStreamTextTests.blob("改到周日了").map { String(format: "%02x", $0) }.joined()
        file.say(11, chat: 1, from: 1, at: "2026-11-03T10:00", nil, extra: "attributedBody = x'\(body)'")
        #expect(try find(file, ["words": .strings(["周日"])]).found == 1)
    }

    @Test func likesAndGroupNoticesAreNotMessagesAndPicturesAreMarked() throws {
        let file = library()
        file.say(11, chat: 1, from: 1, at: "2026-11-03T10:00", "赞了“好的”", extra: "associated_message_type = 2001")
        file.say(12, chat: 1, from: 1, at: "2026-11-03T10:01", nil, extra: "item_type = 2")
        file.say(13, chat: 1, from: 1, at: "2026-11-03T10:02", "\u{FFFC}", attachment: true)
        let lines = try find(file, ["chatId": .string("chat-1")]).passages[0].lines
        #expect(lines.count == 8)
        #expect(lines.last?.attachment == true)
        #expect(lines.last?.text == nil)
    }

    @Test func runningOutOfTimeSaysHowFarBackItGot() throws {
        let file = library()
        file.run("BEGIN")
        for index in 0 ..< MessageStore.readAtOnce { file.say(100 + index, chat: 3, from: 3, at: "2026-12-29T08:00", "通知") }
        file.run("COMMIT")
        var limits = MessageFinder.Limits()
        limits.reading = .zero
        let answer = try find(file, ["words": .strings(["三点"])], limits: limits)
        #expect(answer.found == 0)
        #expect(answer.searchedBackTo == "2026-12-29T08:00")
    }

    @Test func twoHitsCloseTogetherBecomeOnePassageAndLongTextIsCut() throws {
        let file = library()
        file.say(11, chat: 1, from: 1, at: "2026-11-02T10:07", String(repeating: "长", count: 700))
        let answer = try find(file, ["words": .strings(["三点", "印章"])])
        #expect(answer.found == 2)
        #expect(answer.passages.count == 1)
        #expect(answer.passages[0].lines.filter { $0.hit == true }.count == 2)
        #expect(answer.passages[0].lines.last?.text?.count == 600)
        #expect(answer.passages[0].lines.last?.cut == true)
    }

    @Test func theAnswerStaysInsideTheSizeTheServerAccepts() throws {
        let limit = 700
        let known = landlord
        let file = library()
        let found = try MessageFinder(file: file.url, people: { known }).find(question([:]), within: limit)
        #expect((DeviceActionListing.size(of: found) ?? .max) <= limit)
        #expect(found["truncated"] == .bool(true))
    }

    @Test func aLibraryWithAnUnknownLayoutOrNoLibraryIsSaidToBeUnreadable() throws {
        let gone = MessageFinder(file: URL(fileURLWithPath: "/nowhere/chat.db"), people: { .unknown })
        #expect(throws: MessageFindingProblem.unreadable.failure) { try gone.find(question([:]), within: nil) }
        let file = MessagesFile()
        file.run("DROP TABLE chat_message_join")
        #expect(throws: MessageFindingProblem.unreadable.failure) { try find(file, [:]) }
    }

    @Test func lookingNeverChangesTheLibrary() throws {
        let file = library()
        let before = try Data(contentsOf: file.url)
        _ = try find(file, ["words": .strings(["三点"])])
        #expect(try Data(contentsOf: file.url) == before)
    }
}
#endif

@Suite("[MESSAGES] 步骤页里的找信息")
struct MessageSearchStepTests {
    private func step(_ input: String, output: String? = nil) -> ProcessStep {
        ProcessStep(id: UUID().uuidString, title: "", icon: .world, phase: .completed, startedAt: Date(), endedAt: Date(), input: input, tool: "device_action", output: output)
    }

    @Test("写得出和谁、按什么找的，看过的每条是谁在哪个群什么时候说的")
    func found() throws {
        let output = #"{"done":true,"evidence":{"done":{"found":1,"passages":[{"chatId":"c","group":true,"name":"搬家小队","with":["王先生"],"lines":[{"at":"2026-11-02T10:01","fromMe":true,"text":"几点？"},{"at":"2026-11-02T10:02","from":"王先生","text":"三点","hit":true}]},{"chatId":"d","group":false,"with":["小林"],"lines":[{"at":"2026-11-03T08:00","from":"小林","text":"三点见"}]}]}}}"#
        let search = try #require(MessageSearchStep(step(#"{"action":"messages.find","arguments":{"people":["房东"],"words":["三点"],"from":"2026-11-01T00:00"}}"#, output: output)))
        #expect(search.place == .mac && search.people == ["房东"] && search.words == ["三点"] && search.from != nil && search.to == nil)
        #expect(search.lines.map(\.text) == ["几点？", "三点", "三点见"])
        #expect(search.lines.map(\.sender) == [nil, "王先生", "小林"] && search.lines.map(\.group) == ["搬家小队", "搬家小队", nil])
        #expect(search.lines[1].at == DeviceActionTime.localDate("2026-11-02T10:02"))
    }

    @Test("Mac 没连上时写只查了最近几天的备份")
    func away() throws {
        let input = #"{"action":"messages.find","arguments":{}}"#
        let search = try #require(MessageSearchStep(step(input, output: #"{"done":false,"state":"mac_unreadable","recent":{"days":30,"messages":[{"at":"2026-12-29 09:30","from":"+81","text":"到了"}],"truncated":false}}"#)))
        #expect(search.place == .recentOnly(days: 30) && search.lines.map(\.text) == ["到了"])
        #expect(search.lines.first?.at == DeviceActionTime.localDate("2026-12-29T09:30"))
    }

    @Test("[reverse] 开关关着、还没有结果或别的动作，不说在 Mac 上找过")
    func nowhere() {
        let input = #"{"action":"messages.find","arguments":{}}"#
        #expect(MessageSearchStep(step(input, output: #"{"done":false,"state":"switched_off"}"#))?.place == .nowhere)
        #expect(MessageSearchStep(step(input))?.place == .nowhere)
        #expect(MessageSearchStep(step(#"{"action":"files.find","arguments":{}}"#)) == nil)
    }
}
