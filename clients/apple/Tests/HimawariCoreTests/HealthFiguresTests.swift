import Foundation
@testable import HimawariCore
import Testing

@Suite struct HealthFiguresTests {
    static let calendar = HealthDaysTests.calendar
    let today = HealthFigures.days(ending: HealthDaysTests.at(22, 12), count: 1, calendar: HealthDaysTests.calendar)[0]

    func at(_ day: Int, _ hour: Int, _ minute: Int = 0) -> Date { HealthDaysTests.at(day, hour, minute) }

    func value(_ kind: String, _ name: String) throws -> Int {
        try #require(HealthCatalog.kind(kind)?.valueNames.first { $0.value == name }?.key)
    }

    func category(_ kind: String, _ spans: [HealthSpan]) throws -> HealthEntry? {
        HealthFigures.category(try #require(HealthCatalog.kind(kind)), spans: spans, day: today)
    }

    @Test func daysRunFromTodayBackwards() {
        let days = HealthFigures.days(ending: at(22, 12), count: 3, calendar: Self.calendar)
        #expect(days.map { HealthDays.key($0.start, calendar: Self.calendar) } == ["2026-12-22", "2026-12-21", "2026-12-20"])
    }

    @Test func sleepCountsOnlyAsleepStagesAndSaysWhenYouWoke() throws {
        let core = try value(HealthCatalog.sleep, "asleepCore")
        let awake = try value(HealthCatalog.sleep, "awake")
        let entry = HealthFigures.sleep([
            HealthSpan(start: at(22, 0), end: at(22, 3), value: core),
            HealthSpan(start: at(22, 3), end: at(22, 4), value: awake),
            HealthSpan(start: at(22, 4), end: at(22, 7, 12), value: core),
        ], day: today.start, calendar: Self.calendar)
        #expect(entry?.amount == .number(372, unit: "min"))
        #expect(entry?.at == at(22, 7, 12))
        #expect(HealthFigures.sleep([HealthSpan(start: at(22, 0), end: at(22, 3), value: awake)], day: today.start, calendar: Self.calendar) == nil)
    }

    @Test func aSymptomShowsItsLatestDegreeAndNotPresentIsNotShown() throws {
        let mild = try value("headache", "mild")
        let severe = try value("headache", "severe")
        let entry = try category("headache", [HealthSpan(start: at(22, 9), end: at(22, 10), value: severe), HealthSpan(start: at(22, 7), end: at(22, 8), value: mild)])
        #expect(entry?.amount == .named(["severe"]))
        #expect(try category("headache", [HealthSpan(start: at(22, 9), end: at(22, 10), value: value("headache", "notPresent"))]) == nil)
        #expect(try category("headache", [HealthSpan(start: at(21, 9), end: at(21, 10), value: mild)]) == nil)
    }

    @Test func timedEventsShowMinutesShortOnesACountAndAWholeDayJustThatItIsThere() throws {
        #expect(try category("mindfulSession", [HealthSpan(start: at(22, 9), end: at(22, 9, 10))])?.amount == .number(10, unit: "min"))
        let brushed = [HealthSpan(start: at(22, 8), end: at(22, 8).addingTimeInterval(40)), HealthSpan(start: at(22, 9), end: at(22, 9).addingTimeInterval(40))]
        #expect(try category("toothbrushingEvent", brushed)?.amount == .number(2, unit: "count"))
        #expect(try category("pregnancy", [HealthSpan(start: at(1, 0), end: at(30, 0))])?.amount == .named(["present"]))
        let stood = try value("appleStandHour", "stood")
        let idle = try value("appleStandHour", "idle")
        let hours = [HealthSpan(start: at(22, 8), end: at(22, 9), value: stood), HealthSpan(start: at(22, 9), end: at(22, 10), value: idle)]
        #expect(try category("appleStandHour", hours)?.amount == .number(60, unit: "min"))
    }

    @Test func workoutsAddUpAndNameEachTypeOnce() {
        let entry = HealthFigures.workouts([
            HealthSpan(start: at(22, 7), end: at(22, 7, 24), value: 52),
            HealthSpan(start: at(22, 9), end: at(22, 9, 6), value: 52),
            HealthSpan(start: at(21, 9), end: at(21, 10), value: 37),
        ], day: today)
        #expect(entry?.amount == .number(30, unit: "min"))
        #expect(entry?.names == ["walking"])
    }

    @Test func aDayListsItsKindsInTheCatalogOrder() {
        let day = HealthDay(day: "2026-12-22", entries: [
            HealthEntry(kind: "bodyMass", amount: .number(60, unit: "kg")),
            HealthEntry(kind: "stepCount", amount: .number(10, unit: "count")),
        ])
        #expect(day.entries.map(\.kind) == ["stepCount", "bodyMass"])
        #expect(day.entry("bodyMass")?.number == 60)
    }
}

actor FallbackRecorder: HealthFallbackTransport {
    struct Offline: Error {}
    var sent: [[String]] = []
    var switchedOff = 0
    var deleted = 0
    var offline = false
    var whileSaving: (@Sendable () -> Void)?

    func whileSaving(_ change: @escaping @Sendable () -> Void) { whileSaving = change }

    func goOffline(_ offline: Bool) { self.offline = offline }

    func saveHealthFallback(readAt: Date, days: [HealthFallbackDay]) async throws -> HealthFallbackStatus {
        if offline { throw Offline() }
        sent.append(days.map(\.day))
        whileSaving?()
        return HealthFallbackStatus(switchedOn: true, asOf: DeviceActionTime.stamp(readAt))
    }

    func switchOffHealthFallback() async throws -> HealthFallbackStatus {
        if offline { throw Offline() }
        switchedOff += 1
        return HealthFallbackStatus(switchedOn: false, asOf: nil)
    }

    func deleteHealthFallback() async throws {
        if offline { throw Offline() }
        deleted += 1
    }
}

@Suite struct HealthFallbackSyncTests {
    let now = HealthDaysTests.at(22, 12)

    func day(_ ago: Int, _ steps: Double?) -> HealthDay {
        HealthDay(day: HealthDays.key(HealthDaysTests.calendar.date(byAdding: .day, value: -ago, to: now)!, calendar: HealthDaysTests.calendar), entries: steps.map { [HealthEntry(kind: "stepCount", amount: .number($0, unit: "count"))] } ?? [])
    }

    func store(on: Bool = true) throws -> MemoryLocalStore {
        let store = MemoryLocalStore()
        try turn(on, store)
        return store
    }

    func turn(_ on: Bool, _ store: LocalStore) throws {
        try SenseSwitches(store: store).update(.health) { $0 = SenseSwitchState(on: on, introSeen: true) }
    }

    @Test func onlyTodayAndDaysThatChangedAreSentAgain() async throws {
        let recorder = FallbackRecorder()
        let sync = HealthFallbackSync(store: try store(), transport: recorder)
        try await sync.save([day(0, 100), day(1, 200), day(2, nil)], readAt: now)
        #expect(await recorder.sent == [["2026-12-22", "2026-12-21"]])
        try await sync.save([day(0, 100), day(1, 200), day(2, nil)], readAt: now)
        #expect(await recorder.sent.last == ["2026-12-22"])
        try await sync.save([day(0, 150), day(1, nil), day(2, 5)], readAt: now)
        #expect(await recorder.sent.last == ["2026-12-22", "2026-12-21", "2026-12-20"])
    }

    @Test func aFailedSendIsTriedAgainAndTodayGoesLast() async throws {
        let recorder = FallbackRecorder()
        let sync = HealthFallbackSync(store: try store(), transport: recorder)
        let days = (0 ..< 12).map { day($0, Double($0 + 1)) }
        await recorder.goOffline(true)
        await #expect(throws: FallbackRecorder.Offline.self) { try await sync.save(days, readAt: now) }
        await recorder.goOffline(false)
        try await sync.save(days, readAt: now)
        let sent = await recorder.sent
        #expect(sent.map(\.count) == [2, 10])
        #expect(sent.last?.first == "2026-12-22")
    }

    @Test func switchingOffWhileOfflineIsToldOnceLaterUnlessItWasSwitchedOnAgain() async throws {
        let recorder = FallbackRecorder()
        let store = try store()
        let sync = HealthFallbackSync(store: store, transport: recorder)
        try await sync.tellSwitchedOff()
        #expect(await recorder.switchedOff == 0)
        try turn(false, store)
        await recorder.goOffline(true)
        await #expect(throws: FallbackRecorder.Offline.self) { try await sync.tellSwitchedOff() }
        await recorder.goOffline(false)
        try await sync.tellSwitchedOff()
        try await sync.tellSwitchedOff()
        #expect(await recorder.switchedOff == 1)
        try turn(true, store)
        try await sync.save([day(0, 1)], readAt: now)
        try turn(false, store)
        try await sync.tellSwitchedOff()
        #expect(await recorder.switchedOff == 2)
    }

    @Test func aPhoneThatNeverOpenedHealthDoesNotSwitchOffTheCopyOfAnother() async throws {
        let recorder = FallbackRecorder()
        try await HealthFallbackSync(store: MemoryLocalStore(), transport: recorder).tellSwitchedOff()
        #expect(await recorder.switchedOff == 0)
    }

    @Test func nothingMoreIsSentOnceTheSwitchIsOffEvenInTheMiddleOfSending() async throws {
        let recorder = FallbackRecorder()
        let store = try store()
        let sync = HealthFallbackSync(store: store, transport: recorder)
        await recorder.whileSaving { try? SenseSwitches(store: store).update(.health) { $0.on = false } }
        try await sync.save((0 ..< 25).map { day($0, Double($0 + 1)) }, readAt: now)
        #expect(await recorder.sent.count == 1)
        try await sync.save([day(0, 9)], readAt: now)
        #expect(await recorder.sent.count == 1)
    }

    @Test func afterDeletingTheCopyTheNextReadSendsEveryDayAgain() async throws {
        let recorder = FallbackRecorder()
        let sync = HealthFallbackSync(store: try store(), transport: recorder)
        try await sync.save([day(0, 1), day(1, 2)], readAt: now)
        try await sync.delete()
        try await sync.save([day(0, 1), day(1, 2)], readAt: now)
        #expect(await recorder.deleted == 1)
        #expect(await recorder.sent == [["2026-12-22", "2026-12-21"], ["2026-12-22", "2026-12-21"]])
    }

    @Test func figuresGoOutAsAValueWithItsUnitOrAsAName() throws {
        let day = HealthFallbackDay(HealthDay(day: "2026-12-22", entries: [
            HealthEntry(kind: "bodyMass", amount: .number(60.12345, unit: "kg")), HealthEntry(kind: "headache", amount: .named(["mild"])),
        ]))
        let object = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(day)) as? [String: Any])
        let figures = try #require(object["figures"] as? [String: [String: Any]])
        #expect(figures["bodyMass"]?["value"] as? Double == 60.123)
        #expect(figures["bodyMass"]?["unit"] as? String == "kg")
        #expect(figures["headache"]?["label"] as? String == "mild")
        #expect(try JSONDecoder().decode(HealthFallbackDay.self, from: JSONEncoder().encode(day)) == day)
    }
}
