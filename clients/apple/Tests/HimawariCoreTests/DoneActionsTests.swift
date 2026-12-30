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
          {"entryId":"f-1","threadId":"t","threadTitle":null,"tool":"memory_delete","detail":{"zh":"作废一条记忆","en":"Forget a memory","ja":"記憶を無効化"},"title":null,"preview":null,"state":"done","undo":"available","basis":"rule","errorCode":null,"createdAt":"2026-12-14T02:44:43.000Z","settledAt":"2026-12-14T02:44:43.000Z","holdUntil":null,"undoneAt":null,"runId":"run-tidy","reason":{"text":"整理一下我的我的记忆","owner":true},"thing":{"text":{"zh":"出门前提醒带伞","en":"出门前提醒带伞","ja":"出门前提醒带伞"},"before":null,"facts":[],"live":false,"open":null},"grant":null},
          {"entryId":"mail","threadId":"t","threadTitle":null,"tool":"mail_send","detail":{"zh":"发邮件","en":"Send mail","ja":"メールを送る"},"title":null,"preview":null,"state":"done","undo":"none","basis":"approved","errorCode":null,"createdAt":"2026-12-14T02:44:42.000Z","settledAt":null,"holdUntil":null,"undoneAt":null,"runId":"run-tidy","reason":{"text":"整理一下我的我的记忆","owner":true},"thing":null},
          {"entryId":"f-2","threadId":"t","threadTitle":null,"tool":"memory_delete","detail":{"zh":"作废一条记忆","en":"Forget a memory","ja":"記憶を無効化"},"title":null,"preview":null,"state":"done","undo":"undone","basis":"rule","errorCode":null,"createdAt":"2026-12-14T02:44:40.000Z","settledAt":"2026-12-14T02:44:40.000Z","holdUntil":null,"undoneAt":null,"runId":"run-tidy","reason":{"text":"整理一下我的我的记忆","owner":true},"thing":{"text":{"zh":"12/1 考试","en":"12/1 考试","ja":"12/1 考试"},"before":null,"facts":[],"live":true,"open":null}},
          {"entryId":"u-1","threadId":"t","threadTitle":null,"tool":"memory_update","detail":{"zh":"改一条记忆","en":"Update a memory","ja":"記憶を更新"},"title":null,"preview":null,"state":"done","undo":"available","basis":"rule","errorCode":null,"createdAt":"2026-12-14T01:00:00.000Z","settledAt":null,"holdUntil":null,"undoneAt":null,"runId":"run-import","reason":{"text":"导入时 Himawari 发现你搬家了","owner":false},"thing":{"text":{"zh":"住在东京","en":"住在东京","ja":"住在东京"},"before":{"zh":"住在大阪","en":"住在大阪","ja":"住在大阪"},"facts":[],"live":true,"open":null}}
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
        #expect(tidy.entries.first?.thing?.text.zh == "出门前提醒带伞")
        #expect(tidy.entries.first?.thing?.live == false)
        guard case let .memories(imported) = rows[2] else { Issue.record("the changed memory is not its own row"); return }
        #expect(imported.entries.first?.thing?.before?.zh == "住在大阪")
        #expect(imported.ask == nil)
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

    @Test func aChangedEntryLeadsToTheNewestLaterChangeOfTheSameThing() {
        func entry(_ id: String, _ about: String?, _ minute: Double, _ undo: DoneAction.Undo = .available, state: DoneAction.State = .done) -> DoneAction {
            DoneAction(entryId: id, threadId: "t", tool: "memory_update", detail: DoneAction.Detail(zh: "改一条记忆", en: "Update a memory", ja: "記憶を更新"), state: state, undo: undo, createdAt: Date(timeIntervalSince1970: minute * 60), about: about)
        }
        let first = entry("first", "m", 1, .changed)
        let list = [entry("failed", "m", 9, .none, state: .notDone), entry("undone", "m", 8, .undone), entry("other", "n", 7), entry("newest", "m", 5), entry("middle", "m", 3, .changed), first, entry("older", "m", 0)]
        #expect(first.laterChange(in: list)?.entryId == "newest")
        #expect(entry("newest", "m", 5).laterChange(in: list) == nil)
        #expect(entry("unknown", nil, 1, .changed).laterChange(in: list + [entry("nameless", nil, 9)]) == nil)
        #expect(entry("alone", "x", 1, .changed).laterChange(in: list) == nil)
    }

    @Test func theRowOfAChangeIsFoundWhetherItStandsAloneOrAmongMemories() {
        func entry(_ id: String) -> DoneAction {
            DoneAction(entryId: id, threadId: "t", tool: "memory_update", detail: DoneAction.Detail(zh: "改一条记忆", en: "Update a memory", ja: "記憶を更新"), state: .done, undo: .available, createdAt: Date(timeIntervalSince1970: 0))
        }
        let rows: [DoneActionRow] = [.single(entry("alone")), .memories(DoneActionBatch(runId: "run", entries: [entry("m1"), entry("m2")]))]
        #expect(rows.first { $0.holds("m2") }?.id == "memories:run")
        #expect(rows.first { $0.holds("alone") }?.id == "alone")
        #expect(!rows.contains { $0.holds("gone") })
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
        let noticed = DeviceEventDecoder.decode(ServerSentEvent(event: "thread.notices_changed", data: #"{"threadId":"t-3"}"#, id: nil))
        #expect(noticed == .noticesChanged(threadId: "t-3"))
        #expect(DeviceEventDecoder.decode(ServerSentEvent(event: "thread.notices_changed", data: "{}", id: nil)) == nil)
    }

    @Test func titlesFallBackToTheDetailInTheOwnersLanguage() throws {
        let snapshot = try DoneActionsSnapshot.decode(Data(Self.snapshot.utf8))
        #expect(snapshot.entries[1].title == nil)
        #expect(snapshot.entries[1].detail.text(for: ["en-US"]) == "Use a connected app")
        #expect(snapshot.entries[1].detail.text(for: ["ja-JP"]) == "連携したアプリを使う")
        #expect(snapshot.entries[1].detail.text(for: ["zh-Hans-CN"]) == "用连接的应用做事")
        #expect(snapshot.entries[0].shownTitle == "在日历加了“和山田吃饭”")
    }

    @Test func readsTheThingItselfWhereItCameFromAndWhatTheButtonDoesFromTheServer() throws {
        let json = """
        {"payload":{"generatedAt":"2026-12-18T01:00:00.000Z","more":false,"holdSeconds":10,"holdChoices":[0,10],"entries":[
          {"entryId":"r-1","threadId":"t","threadTitle":null,"tool":"reminder_create","detail":{"zh":"建提醒","en":"Set a reminder","ja":"リマインダー"},"title":null,"preview":null,"state":"done","undo":"available","basis":"rule","errorCode":null,"createdAt":"2026-12-17T16:57:00.000Z","settledAt":null,"holdUntil":null,"undoneAt":null,"runId":"run-review","file":null,
           "name":{"zh":"提醒","en":"Reminder","ja":"リマインダー"},
           "thing":{"text":{"zh":"买小玩具","en":"买小玩具","ja":"买小玩具"},"before":null,"facts":[{"label":{"zh":"提醒时间","en":"Remind at","ja":"通知日時"},"value":null,"at":"2026-12-20T00:00:00.000Z"}],"live":true,"open":{"screen":"timer","id":"rem-1"}},
           "source":{"label":{"zh":"Himawari 回顾时自己做的","en":"e","ja":"j"},"at":"2026-12-17T16:45:00.000Z"},
           "reason":{"text":"之前没有提醒","owner":false},"grant":null,
           "undoAction":{"label":{"zh":"删除这个提醒","en":"Delete this reminder","ja":"削除"},"destructive":true,"done":{"zh":"已删除，到时不会再提醒你","en":"Deleted","ja":"削除しました"}}},
          {"entryId":"old","threadId":"t","threadTitle":null,"tool":"mail_send","detail":{"zh":"发邮件","en":"Send mail","ja":"メールを送る"},"title":null,"preview":null,"state":"done","undo":"none","basis":"approved","errorCode":null,"createdAt":"2026-12-17T15:00:00.000Z","settledAt":null,"holdUntil":null,"undoneAt":null,
           "thing":{"text":{"zh":"x","en":"x","ja":"x"},"before":null,"facts":[],"live":true,"open":{"screen":"somewhere-new","id":"z"}}}
        ]}}
        """
        let entries = try DoneActionsSnapshot.decode(Data(json.utf8)).entries
        let reminder = entries[0]
        #expect(reminder.name?.zh == "提醒")
        #expect(reminder.thing?.facts.first?.at == ISO8601DateFormatter().date(from: "2026-12-20T00:00:00Z"))
        #expect(reminder.thing?.open?.timerId == "rem-1")
        #expect(reminder.source?.label.zh == "Himawari 回顾时自己做的")
        #expect(reminder.reason == DoneAction.Reason(text: "之前没有提醒", owner: false))
        #expect(reminder.undoAction?.destructive == true)
        #expect(reminder.undoAction?.done.zh == "已删除，到时不会再提醒你")
        #expect(entries[1].name == nil)
        #expect(entries[1].undoAction == nil)
        #expect(entries[1].thing?.open?.timerId == nil)
    }

    @Test func whatOneRunChangedTodayIsOneThingDoneAndMemoriesAndUndoneOnesAreNot() throws {
        let day = Date(timeIntervalSince1970: 1_797_217_200)
        func entry(_ id: String, tool: String = "device_action", run: String? = nil, state: DoneAction.State = .done, undo: DoneAction.Undo = .none, hoursAgo: Double = 0) -> DoneAction {
            DoneAction(entryId: id, threadId: "t", tool: tool, detail: DoneAction.Detail(zh: id, en: id, ja: id), state: state, undo: undo, createdAt: day.addingTimeInterval(-hoursAgo * 3_600), runId: run, thing: DoneAction.Thing(text: DoneAction.Detail(zh: id, en: id, ja: id)))
        }
        let rounds = DoneActionList.rounds([
            entry("move", run: "r1", undo: .available, hoursAgo: 2),
            entry("tell", run: "r1", hoursAgo: 1),
            entry("alone"),
            entry("memory", tool: "memory_update", run: "r2"),
            entry("taken back", undo: .undone),
            entry("not yet", state: .waiting),
            entry("yesterday", hoursAgo: 24),
        ], on: day, calendar: tokyo)
        #expect(rounds.map(\.id) == ["alone", "r1"])
        #expect(rounds[1].entries.map(\.entryId) == ["tell", "move"])
        #expect(rounds.map(\.canUndo) == [false, true])
    }
}
