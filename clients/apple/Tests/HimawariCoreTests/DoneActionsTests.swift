import Foundation
import Testing
@testable import HimawariCore

@Suite struct DoneActionsTests {
    private static let snapshot = """
    {"schemaVersion":"v2","kind":"snapshot","type":"actions.snapshot","messageId":"m","payload":{"generatedAt":"2026-12-12T08:00:00.000Z","more":true,"holdSeconds":10,"holdChoices":[0,5,10,20,30],"entries":[
      {"entryId":"a-cal","threadId":"t-1","threadTitle":"帮我约山田周五吃饭","tool":"device_action","detail":{"zh":"在日历加日程","en":"Add a calendar event","ja":"カレンダーに予定を追加"},"title":"在日历加了“和山田吃饭”","preview":null,"state":"done","undo":"available","basis":"approved","errorCode":null,"createdAt":"2026-12-12T01:42:00.123Z","settledAt":"2026-12-12T01:42:01.000Z","holdUntil":null,"undoneAt":null},
      {"entryId":"a-issue","threadId":"t-2","threadTitle":null,"tool":"connector_call","detail":{"zh":"用连接的应用做事","en":"Use a connected app","ja":"連携したアプリを使う"},"title":null,"preview":null,"state":"done","undo":"try","basis":"allowance","errorCode":null,"createdAt":"2026-12-11T15:00:00.000Z","settledAt":null,"holdUntil":null,"undoneAt":null},
      {"entryId":"a-mail","threadId":"t-3","threadTitle":"回报价","tool":"mail_send","detail":{"zh":"发邮件","en":"Send mail","ja":"メールを送る"},"title":"发邮件给 田中","preview":"报价单附上","state":"waiting","undo":"withdrawable","basis":null,"errorCode":null,"createdAt":"2026-12-12T07:59:58.000Z","settledAt":null,"holdUntil":"2026-12-12T08:00:08.000Z","undoneAt":null},
      {"entryId":"a-rule","threadId":"t-4","threadTitle":"整理邮件","tool":"owner_rule_set","detail":{"zh":"立规则","en":"Set a rule","ja":"ルールを決める"},"title":null,"preview":null,"state":"done","undo":"changed","basis":"rule","errorCode":null,"createdAt":"2026-12-11T12:00:00.000Z","settledAt":"2026-12-11T12:00:00.000Z","holdUntil":null,"undoneAt":null}
    ]}}
    """

    private var tokyo: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Tokyo")!
        return calendar
    }

    @Test func decodesEveryUndoStateAndKeepsTheServerTimestampForPaging() throws {
        let snapshot = try DoneActionsSnapshot.decode(Data(Self.snapshot.utf8))
        #expect(snapshot.entries.map(\.undo) == [.available, .attempt, .withdrawable, .changed])
        #expect(snapshot.entries.map(\.basis) == [.approved, .allowance, nil, .rule])
        #expect(snapshot.entries[0].cursor == "2026-12-12T01:42:00.123Z")
        #expect(snapshot.entries[0].detail.en == "Add a calendar event")
        #expect(snapshot.entries[2].holdUntil != nil)
        #expect(snapshot.more)
        #expect(snapshot.holdSeconds == 10)
        #expect(snapshot.holdChoices == [0, 5, 10, 20, 30])
    }

    @Test func countsOnlyWhatCanStillBeUndoneTriedOrStopped() throws {
        let snapshot = try DoneActionsSnapshot.decode(Data(Self.snapshot.utf8))
        #expect(DoneActionList.undoableCount(snapshot.entries) == 3)
        #expect(DoneActionList.undoableCount(snapshot.entries.filter { $0.undo == .changed }) == 0)
    }

    @Test func groupsByLocalDayNewestFirst() throws {
        let snapshot = try DoneActionsSnapshot.decode(Data(Self.snapshot.utf8))
        let now = ISO8601DateFormatter().date(from: "2026-12-12T09:00:00Z")!
        let groups = DoneActionList.groups(snapshot.entries, now: now, calendar: tokyo)
        #expect(groups.map(\.day) == [.today, .yesterday])
        #expect(groups[0].entries.map(\.entryId) == ["a-mail", "a-cal", "a-issue"])
    }

    @Test func theStreamSaysWhichThreadHasSomethingWaiting() {
        let held = DeviceEventDecoder.decode(ServerSentEvent(event: "actions.held", data: #"{"threadId":"t-3"}"#, id: nil))
        #expect(held == .actionsHeld(threadId: "t-3"))
        #expect(DeviceEventDecoder.decode(ServerSentEvent(event: "actions.held", data: "{}", id: nil)) == nil)
    }

    @Test func titlesFallBackToTheDetailInTheOwnersLanguage() throws {
        let snapshot = try DoneActionsSnapshot.decode(Data(Self.snapshot.utf8))
        #expect(snapshot.entries[1].title == nil)
        #expect(snapshot.entries[1].detail.text(for: ["en-US"]) == "Use a connected app")
        #expect(snapshot.entries[1].detail.text(for: ["ja-JP"]) == "連携したアプリを使う")
        #expect(snapshot.entries[1].detail.text(for: ["zh-Hans-CN"]) == "用连接的应用做事")
        #expect(snapshot.entries[0].shownTitle == "在日历加了“和山田吃饭”")
    }
}
