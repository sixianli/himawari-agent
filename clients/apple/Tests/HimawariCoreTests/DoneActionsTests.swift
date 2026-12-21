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

    @Test func memoryChangesOfOneRequestShareOneRowAndOtherActionsKeepTheirOwn() throws {
        let json = """
        {"payload":{"generatedAt":"2026-12-14T03:00:00.000Z","more":false,"holdSeconds":10,"holdChoices":[0,10],"entries":[
          {"entryId":"f-1","threadId":"t","threadTitle":null,"tool":"memory_delete","detail":{"zh":"作废一条记忆","en":"Forget a memory","ja":"記憶を無効化"},"title":null,"preview":null,"state":"done","undo":"available","basis":"rule","errorCode":null,"createdAt":"2026-12-14T02:44:43.000Z","settledAt":"2026-12-14T02:44:43.000Z","holdUntil":null,"undoneAt":null,"runId":"run-tidy","ask":"整理一下我的我的记忆","target":{"text":"出门前提醒带伞","before":null},"basisNote":{"zh":"只动你自己的数据，能撤回，也不发给别人，这类事默认直接做。","en":"e","ja":"j"}},
          {"entryId":"mail","threadId":"t","threadTitle":null,"tool":"mail_send","detail":{"zh":"发邮件","en":"Send mail","ja":"メールを送る"},"title":null,"preview":null,"state":"done","undo":"none","basis":"approved","errorCode":null,"createdAt":"2026-12-14T02:44:42.000Z","settledAt":null,"holdUntil":null,"undoneAt":null,"runId":"run-tidy","ask":"整理一下我的我的记忆","target":null,"basisNote":null},
          {"entryId":"f-2","threadId":"t","threadTitle":null,"tool":"memory_delete","detail":{"zh":"作废一条记忆","en":"Forget a memory","ja":"記憶を無効化"},"title":null,"preview":null,"state":"done","undo":"undone","basis":"rule","errorCode":null,"createdAt":"2026-12-14T02:44:40.000Z","settledAt":"2026-12-14T02:44:40.000Z","holdUntil":null,"undoneAt":null,"runId":"run-tidy","ask":"整理一下我的我的记忆","target":{"text":"12/1 考试","before":null},"basisNote":null},
          {"entryId":"u-1","threadId":"t","threadTitle":null,"tool":"memory_update","detail":{"zh":"改一条记忆","en":"Update a memory","ja":"記憶を更新"},"title":null,"preview":null,"state":"done","undo":"available","basis":"rule","errorCode":null,"createdAt":"2026-12-14T01:00:00.000Z","settledAt":null,"holdUntil":null,"undoneAt":null,"runId":"run-import","ask":null,"target":{"text":"住在东京","before":"住在大阪"},"basisNote":null}
        ]}}
        """
        let snapshot = try DoneActionsSnapshot.decode(Data(json.utf8))
        let groups = DoneActionList.groups(snapshot.entries, now: Date(timeIntervalSince1970: 1_797_217_200), calendar: tokyo)
        let rows = try #require(groups.first).rows
        #expect(rows.map(\.id) == ["memories:run-tidy", "mail", "memories:run-import"])
        guard case let .memories(tidy) = rows[0] else { Issue.record("the forgotten memories are not one row"); return }
        #expect(tidy.count(.forgotten) == 2)
        #expect(tidy.ask == "整理一下我的我的记忆")
        #expect(tidy.undoable.map(\.entryId) == ["f-1"])
        #expect(tidy.entries.first?.target == DoneAction.Target(text: "出门前提醒带伞"))
        #expect(tidy.entries.first?.basisNote?.zh.hasPrefix("只动你自己的数据") == true)
        guard case let .memories(imported) = rows[2] else { Issue.record("the changed memory is not its own row"); return }
        #expect(imported.entries.first?.target?.before == "住在大阪")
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

    @Test func anUndoThatBrokeOffCanBeTappedAgainAndOneThatCannotGoThroughHasNoButton() {
        func entry(_ undo: DoneAction.Undo) -> DoneAction {
            DoneAction(entryId: "a", threadId: "t", tool: "memory_update", detail: DoneAction.Detail(zh: "改一条记忆", en: "Update a memory", ja: "記憶を更新"), state: .done, undo: undo, createdAt: Date(timeIntervalSince1970: 0))
        }
        #expect([DoneAction.Undo.available, .failed].allSatisfy { entry($0).canUndo })
        #expect([DoneAction.Undo.changed, .gone, .undoing, .undone, .none].allSatisfy { !entry($0).canUndo })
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
