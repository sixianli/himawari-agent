import Foundation
import HimawariCore
import Testing

struct OwedThingsTests {
    private func thing(_ id: String, _ status: OwedThing.Status, missing: String, messages: [String], created: TimeInterval = 0) -> OwedThing {
        OwedThing(
            itemId: id,
            status: status,
            what: id,
            missing: missing,
            progress: "",
            requests: messages.map { OwedThing.Request(messageId: $0, threadId: "t", saidAt: Date(timeIntervalSince1970: 0), text: nil) },
            createdAt: Date(timeIntervalSince1970: created),
            updatedAt: Date(timeIntervalSince1970: created)
        )
    }

    @Test func theSnapshotKeepsEveryRequestAndTheOpenQuestion() throws {
        let json = #"{"type":"owed.snapshot","payload":{"items":[{"itemId":"owed-1","status":"asked","what":"订位","missing":"打电话","progress":"查好了","note":null,"requests":[{"messageId":"m1","threadId":"t1","saidAt":"2026-12-22T00:00:00.000Z","text":"帮我订位","tapped":false},{"messageId":"m2","threadId":"t1","saidAt":"2026-12-22T01:00:00.000Z","text":null,"tapped":true}],"question":{"threadId":"t1","messageId":"m9","optionId":"call","options":{"setId":"s","items":[{"optionId":"call","label":"打电话订位","reason":null,"action":null,"ownerPresence":false,"launch":null,"state":"open"}]}},"createdAt":"2026-12-22T00:00:00.000Z","updatedAt":"2026-12-22T02:00:00.000Z"}],"more":false,"generatedAt":"2026-12-22T02:00:00.000Z"}}"#
        let item = try #require(try OwedSnapshot.decode(Data(json.utf8)).items.first)
        #expect(item.status == .asked)
        #expect(item.requests.map(\.text) == ["帮我订位", nil])
        #expect(item.requests.map(\.tapped) == [false, true])
        #expect(item.question?.item?.label == "打电话订位")
        #expect(item.isWaiting)
        #expect(!item.canPutBack)
    }

    @Test func theSnapshotReadsWhatWaitsForAToolAndAnOlderServerHasNone() throws {
        let waits = #"{"payload":{"items":[],"waits":[{"itemId":"r-0123456789","what":"今天的新闻，还没查到","tool":"联网搜索","until":"2026-12-22T15:00:00.000Z"}],"more":false,"generatedAt":"2026-12-22T02:00:00.000Z"}}"#
        let expected = ToolWait(itemId: "r-0123456789", what: "今天的新闻，还没查到", tool: "联网搜索", until: Date(timeIntervalSince1970: 1_797_951_600))
        #expect(try OwedSnapshot.decode(Data(waits.utf8)).waits == [expected])
        let older = #"{"payload":{"items":[],"more":false,"generatedAt":"2026-12-22T02:00:00.000Z"}}"#
        #expect(try OwedSnapshot.decode(Data(older.utf8)).waits.isEmpty)
    }

    @Test func groupsCountTheMessagesThatAskedAndPutTheMostWantedFirst() {
        let items = [
            thing("mail", .owed, missing: "自己的邮箱", messages: ["m1"]),
            thing("table", .owed, missing: "打电话", messages: ["m2", "m3"]),
            thing("plumber", .owed, missing: "打电话", messages: ["m3"]),
            thing("ready", .asked, missing: "看日历", messages: ["m4", "m5", "m6", "m7"]),
            thing("dropped", .dropped, missing: "打电话", messages: ["m8", "m9"]),
        ]
        let groups = OwedList.groups(items)
        #expect(groups.map(\.missing) == ["打电话", "自己的邮箱"])
        #expect(groups.map(\.timesRequested) == [2, 1])
        #expect(groups.first?.items.map(\.itemId) == ["table", "plumber"])
        #expect(OwedList.ready(items).map(\.itemId) == ["ready"])
        #expect(OwedList.past(items).map(\.itemId) == ["dropped"])
    }

    @Test func onlyDroppedOrOutdatedThingsCanBePutBack() {
        for status in [OwedThing.Status.dropped, .outdated] {
            #expect(thing("x", status, missing: "", messages: []).canPutBack)
        }
        for status in [OwedThing.Status.owed, .asked, .doing, .done] {
            #expect(!thing("x", status, missing: "", messages: []).canPutBack)
        }
    }

    @Test func onlyAThingWithAnOpenQuestionCanBeAnsweredOnTheTasksPage() throws {
        let options = try JSONDecoder().decode(MessageOptions.self, from: Data(#"{"setId":"s","items":[{"optionId":"go","label":"现在办","state":"open"}]}"#.utf8))
        let asked = OwedThing(itemId: "podcast", status: .asked, what: "把播客转成文字", missing: "转写声音", progress: "", requests: [], question: OwedThing.Question(threadId: "t", messageId: "m", optionId: "go", options: options), createdAt: Date(), updatedAt: Date())
        let items = [asked, thing("silent", .asked, missing: "看日历", messages: []), thing("mail", .owed, missing: "自己的邮箱", messages: [])]
        #expect(OwedList.answerable(items).map(\.itemId) == ["podcast"])
        #expect(OwedList.unanswerable(items).map(\.itemId) == ["silent"])
    }
}
