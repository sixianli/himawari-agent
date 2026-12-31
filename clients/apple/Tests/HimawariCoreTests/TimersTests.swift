import Foundation
import Testing
@testable import HimawariCore

@Suite struct TimersTests {
    private static let snapshot = """
    {"schemaVersion":"v2","kind":"snapshot","type":"timers.snapshot","messageId":"m","payload":{"generatedAt":"2026-11-25T12:00:00.000Z","timers":[
      {"timerId":"t-rent","kind":"reminder","title":"交房租","task":"提醒我交房租","ownerWords":null,"schedule":"12 月 1 日 9:00","createdBy":"owner","status":"active","nextAt":"2026-12-01T00:00:00.000Z","lastAt":null,"runCount":0,"spentMicros":0,"runBudgetMicros":null,"lastResult":null,"createdAt":"2026-11-20T00:00:00.000Z"},
      {"timerId":"t-news","kind":"recurring","title":null,"task":"每天早上整理一下 AI 新闻，挑三条最重要的给我\\n只看英文一手来源","ownerWords":"- 每天早上给我看看 AI 新闻\\n- 只要英文的","schedule":"每天 8:00","createdBy":"agreed","status":"paused","nextAt":null,"lastAt":"2026-11-24T23:00:00Z","runCount":12,"spentMicros":60000,"runBudgetMicros":20000,"lastResult":{"text":"挑了三条","at":"2026-11-24T23:00:00Z"},"createdAt":"2026-11-12T00:00:00.000Z"},
      {"timerId":"c-0a1b2c3d4e","kind":"condition","title":"等山田回信","task":"告诉我","ownerWords":null,"schedule":"-","createdBy":"owner","status":"active","nextAt":null,"lastAt":"2026-11-25T00:40:00.000Z","runCount":2,"spentMicros":0,"runBudgetMicros":null,"lastResult":{"text":"回了","at":"2026-11-25T00:41:00.000Z"},"createdAt":"2026-11-24T00:00:00.000Z","condition":"山田回了报价的信","checkEveryMinutes":null},
      {"timerId":"c-5f6a7b8c9d","kind":"condition","title":"盯机票","task":"告诉我价格","ownerWords":null,"schedule":"-","createdBy":"agreed","status":"cancelled","nextAt":null,"lastAt":null,"runCount":0,"spentMicros":0,"runBudgetMicros":20000,"lastResult":null,"createdAt":"2026-11-24T00:00:00.000Z","condition":"机票降到五千以下","checkEveryMinutes":60},
      {"timerId":"t-gone","kind":"follow_up","title":"问田中","task":"问田中报价","ownerWords":null,"schedule":"周五","createdBy":"self","status":"cancelled","nextAt":null,"lastAt":null,"runCount":0,"spentMicros":0,"runBudgetMicros":50000,"lastResult":null,"createdAt":"2026-11-12T00:00:00.000Z"}
    ]}}
    """

    private func at(_ text: String) -> Date { ISO8601DateFormatter().date(from: text)! }

    private func timer(_ id: String, _ kind: OwnerTimer.Kind, _ status: OwnerTimer.Status, next: String? = nil, created: String = "2026-11-01T00:00:00Z") -> OwnerTimer {
        OwnerTimer(timerId: id, kind: kind, task: id, schedule: "s", createdBy: .owner, status: status, nextAt: next.map(at), createdAt: at(created))
    }

    @Test func decodesTheSnapshotWithNullableFields() throws {
        let snapshot = try TimersSnapshot.decode(Data(Self.snapshot.utf8))
        #expect(snapshot.timers.map(\.timerId) == ["t-rent", "t-news", "c-0a1b2c3d4e", "c-5f6a7b8c9d", "t-gone"])
        let news = snapshot.timers[1]
        #expect(news.kind == .recurring)
        #expect(news.createdBy == .agreed)
        #expect(news.status == .paused)
        #expect(news.runBudgetMicros == 20000)
        #expect(news.lastResult?.text == "挑了三条")
        #expect(snapshot.timers[0].runBudgetMicros == nil)
        #expect(snapshot.timers[0].lastResult == nil)
        #expect(snapshot.timers[0].condition == nil)
        #expect(snapshot.timers[0].checkEveryMinutes == nil)
    }

    @Test func decodesConditionTasksWithWhatTheyWaitForAndHowTheyAreChecked() throws {
        let snapshot = try TimersSnapshot.decode(Data(Self.snapshot.utf8))
        let yamada = snapshot.timers[2]
        #expect(yamada.kind == .condition)
        #expect(yamada.condition == "山田回了报价的信")
        #expect(yamada.checkEveryMinutes == nil)
        #expect(yamada.runCount == 2)
        #expect(snapshot.timers[3].checkEveryMinutes == 60)
        #expect(!yamada.canPause)
    }

    @Test func timedOnesComeFirstAndConditionTasksWaitBelowThem() throws {
        let snapshot = try TimersSnapshot.decode(Data(Self.snapshot.utf8))
        let groups = TimerList.groups(snapshot.timers)
        #expect(groups.first?.stage == .next)
        #expect(groups.first?.timers.contains { $0.kind == .condition } == false)
        #expect(groups.first { $0.stage == .waiting }?.timers.map(\.timerId) == ["c-0a1b2c3d4e"])
    }

    @Test func aTimerWithoutATitleShowsTheWholeFirstLineOfItsTaskAndIsNotCutByCounting() throws {
        let snapshot = try TimersSnapshot.decode(Data(Self.snapshot.utf8))
        #expect(snapshot.timers[0].name == "交房租")
        #expect(snapshot.timers[1].name == "每天早上整理一下 AI 新闻，挑三条最重要的给我")
        let short = OwnerTimer(timerId: "x", kind: .reminder, title: "  ", task: "\n买牛奶\n别忘了", schedule: "s", createdBy: .her, createdAt: Date())
        #expect(short.name == "买牛奶")
    }

    @Test func sayingHowOftenIsReadFromTheServerAndUnknownWordsDoNotBreakTheList() throws {
        func read(_ repeats: String) throws -> OwnerTimer.Repeats? {
            let json = Self.snapshot.replacingOccurrences(of: "\"schedule\":\"每天 8:00\"", with: "\"schedule\":\"每天 8:00\",\"repeats\":\(repeats)")
            return try TimersSnapshot.decode(Data(json.utf8)).timers[1].repeats
        }
        #expect(try read(#"{"every":"day","minutes":null}"#) == .day)
        #expect(try read(#"{"every":"year","minutes":null}"#) == .year)
        #expect(try read(#"{"every":"minutes","minutes":5}"#) == .minutes(5))
        #expect(try read(#"{"every":"moon","minutes":null}"#) == .other)
        #expect(try read("null") == nil)
        #expect(try TimersSnapshot.decode(Data(Self.snapshot.utf8)).timers[1].repeats == nil)
    }

    @Test func timersAreListedDayByDayInTheOrderTheyHappen() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: "Asia/Tokyo"))
        let days = TimerList.days([
            timer("next morning", .reminder, .active, next: "2026-11-27T00:00:00Z"),
            timer("late", .reminder, .active, next: "2026-11-26T14:59:00Z"),
            timer("past midnight", .reminder, .active, next: "2026-11-26T15:01:00Z"),
            timer("whenever", .condition, .active),
        ], calendar: calendar)
        #expect(days.map { $0.timers.map(\.timerId) } == [["late"], ["past midnight", "next morning"]])
    }

    @Test func ownerWordsDropTheListDashAndEmptyLines() throws {
        let snapshot = try TimersSnapshot.decode(Data(Self.snapshot.utf8))
        #expect(snapshot.timers[1].ownerWordLines == ["每天早上给我看看 AI 新闻", "只要英文的"])
        #expect(snapshot.timers[0].ownerWordLines.isEmpty)
    }

    @Test func groupsAreNextThenWaitingThenPausedAndSkipEmptyOnes() {
        let timers = [
            timer("f1", .followUp, .active, next: "2026-11-27T00:00:00Z"),
            timer("r1", .reminder, .active, next: "2026-11-28T00:00:00Z"),
            timer("c1", .recurring, .cancelled),
        ]
        #expect(TimerList.groups(timers).map(\.stage) == [.next])
        #expect(TimerList.groups(timers).first?.timers.map(\.timerId) == ["f1", "r1"])
        let mixed = timers + [timer("w1", .condition, .active), timer("p1", .recurring, .paused), timer("p2", .condition, .paused)]
        #expect(TimerList.groups(mixed).map(\.stage) == [.next, .waiting, .paused])
        #expect(TimerList.groups([timer("p", .reminder, .paused)]).map(\.stage) == [.paused])
        #expect(TimerList.groups([timer("x", .recurring, .finished), timer("y", .followUp, .cancelled)]).isEmpty)
    }

    @Test func activeComeFirstByNextTimeThenPausedNewestFirst() {
        let timers = [
            timer("p-old", .recurring, .paused, created: "2026-11-01T00:00:00Z"),
            timer("a-none", .recurring, .active),
            timer("a-late", .recurring, .active, next: "2026-12-02T00:00:00Z"),
            timer("p-new", .recurring, .paused, created: "2026-11-20T00:00:00Z"),
            timer("a-soon", .recurring, .active, next: "2026-11-26T00:00:00Z"),
        ]
        #expect(TimerList.groups(timers).map { $0.timers.map(\.timerId) } == [["a-soon", "a-late", "a-none"], ["p-new", "p-old"]])
    }

    @Test func comingUpIsTodayAndTomorrowOrTheNearestOneAfterThat() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: "Asia/Tokyo"))
        let now = try #require(calendar.date(from: DateComponents(year: 2026, month: 12, day: 28, hour: 22, minute: 30)))
        func at(day: Int, _ hour: Int, _ minute: Int = 0) throws -> Date {
            try #require(calendar.date(from: DateComponents(year: 2026, month: 12, day: day, hour: hour, minute: minute)))
        }
        func waiting(_ id: String, _ kind: OwnerTimer.Kind, _ status: OwnerTimer.Status, _ next: Date?) -> OwnerTimer {
            OwnerTimer(timerId: id, kind: kind, title: id, task: id, schedule: "-", createdBy: .owner, status: status, nextAt: next, createdAt: now)
        }
        func upcoming(_ timers: [OwnerTimer]) -> [String] {
            TimerList.upcoming(timers, after: now, calendar: calendar).map(\.timerId)
        }
        let silent = [
            waiting("paused", .recurring, .paused, try at(day: 29, 8)),
            waiting("condition", .condition, .active, try at(day: 28, 23)),
            waiting("past", .reminder, .active, try at(day: 28, 9)),
            waiting("finished", .reminder, .finished, try at(day: 29, 9)),
            waiting("no time", .recurring, .active, nil),
        ]
        let later = [waiting("new year", .reminder, .active, try at(day: 31, 23)), waiting("day after", .recurring, .active, try at(day: 30, 0))]
        let soon = [waiting("tomorrow night", .reminder, .active, try at(day: 29, 23, 59)), waiting("tonight", .recurring, .active, try at(day: 28, 23))]
        #expect(upcoming(silent + later + soon) == ["tonight", "tomorrow night"])
        #expect(upcoming(silent + later) == ["day after"])
        #expect(upcoming(silent).isEmpty)
        #expect(upcoming([]).isEmpty)
    }

    @Test func remindersCannotBePaused() {
        #expect(!timer("r", .reminder, .active).canPause)
        #expect(timer("c", .recurring, .active).canPause)
        #expect(timer("f", .followUp, .active).canPause)
        #expect(!timer("w", .condition, .active).canPause)
    }
}
