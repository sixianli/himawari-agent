import Foundation
import HimawariCore
import Testing
@testable import HimawariSenses

@MainActor
@Suite struct HealthPageModelTests {
    private func model(on: Bool = true) throws -> (SensesModel, RecordingSensesService) {
        let service = RecordingSensesService()
        service.server = SensesReconcileTests.allowingServer
        let store = MemoryLocalStore()
        try SenseSwitches(store: store).update(.health) { $0 = SenseSwitchState(on: on, introSeen: true) }
        return (SensesModel(service: service, store: store), service)
    }

    @Test func readingThePhoneKeepsWhatWasReadAndSharesOnlyTheNewestDaysWithTheServer() async throws {
        let (model, service) = try model()
        await model.readHealthOnPhone()
        await model.readEarlierHealthOnPhone()
        #expect(service.healthReads == [[0, 30], [30, 30]])
        #expect(service.shared.map(\.days.count) == [30])
        #expect(model.healthOnPhone.reading?.days.count == 60)
        #expect(model.healthOnPhone.reading?.hasEarlier == false)
        await model.readEarlierHealthOnPhone()
        #expect(service.healthReads.count == 2)
        await model.readHealthOnPhone()
        #expect(model.healthOnPhone.reading?.days.count == 60)
        #expect(model.healthOnPhone.reading?.days.map(\.day) == model.healthOnPhone.reading?.days.map(\.day).sorted(by: >))
        #expect(model.healthOnPhone.reading?.readAt == Date(timeIntervalSince1970: 3))
    }

    private func reading(days count: Int, empty: Set<Int> = [], hasEarlier: Bool = false) -> HealthPhoneReading {
        let days = (0 ..< count).map { ago in
            HealthDay(
                day: PerceptionTime.shift(day: "2026-12-22", by: -ago) ?? "",
                entries: empty.contains(ago) ? [] : [HealthEntry(kind: HealthCatalog.steps, amount: .number(1, unit: "count"))]
            )
        }
        return HealthPhoneReading(readAt: Date(timeIntervalSince1970: 0), days: days, hasEarlier: hasEarlier)
    }

    @Test func thePageListsAtMostTheSevenDaysBeforeTodayAndLeavesTheRestToTheOlderPage() {
        let month = reading(days: 30, empty: [3, 12])
        #expect(month.recentDays.map(\.day) == ["2026-12-21", "2026-12-20", "2026-12-18", "2026-12-17", "2026-12-16", "2026-12-15"])
        #expect(month.olderDays.first?.day == "2026-12-14")
        #expect(month.olderDays.count == 21)
        #expect(month.hasOlderDays)
    }

    @Test func theOlderRowIsThereOnlyWhenThereIsSomethingOlder() {
        #expect(!reading(days: 8).hasOlderDays)
        #expect(reading(days: 8).hasEarlierDays)
        #expect(reading(days: 8, hasEarlier: true).hasOlderDays)
        #expect(!reading(days: 1).hasEarlierDays)
        #expect(!reading(days: 30, empty: Set(1 ..< 30)).hasEarlierDays)
        #expect(reading(days: 30, empty: Set(1 ..< 30), hasEarlier: true).hasEarlierDays)
    }

    @Test func leavingTheOlderPageWhileItReadsIsNotAFailedRead() async throws {
        let (model, service) = try model()
        await model.readHealthOnPhone()
        service.healthProblem = .unreadable
        let left = Task { await model.readEarlierHealthOnPhone() }
        left.cancel()
        await left.value
        #expect(model.healthOnPhone.problem == nil)
        await model.readEarlierHealthOnPhone()
        #expect(model.healthOnPhone.problem == .unreadable)
        #expect(model.healthOnPhone.reading?.days.count == 30)
    }

    @Test func aFailedReadKeepsTheEarlierNumbersWithTheirTimeAndSaysItFailed() async throws {
        let (model, service) = try model()
        await model.readHealthOnPhone()
        service.healthProblem = .locked
        await model.readHealthOnPhone()
        #expect(model.healthOnPhone.problem == .locked)
        #expect(model.healthOnPhone.reading?.readAt == Date(timeIntervalSince1970: 1))
        #expect(service.shared.count == 1)
        service.healthProblem = nil
        await model.readHealthOnPhone()
        #expect(model.healthOnPhone.problem == nil)
    }

    @Test func aSwitchedOffPageNeitherReadsThePhoneNorShares() async throws {
        let (model, service) = try model(on: false)
        await model.readHealthOnPhone()
        #expect(service.healthReads.isEmpty)
        #expect(service.shared.isEmpty)
    }

    @Test func turningHealthOffForgetsWhatWasReadAndTellsTheServer() async throws {
        let (model, service) = try model()
        await model.readHealthOnPhone()
        await model.turnOff(.health)
        #expect(model.healthOnPhone.reading == nil)
        #expect(service.toldHealthOff == 1)
        await model.turnOff(.clipboard)
        #expect(service.toldHealthOff == 1)
    }

    @Test func deletingTheCopyOnlyTouchesTheServerCopy() async throws {
        let (model, service) = try model()
        await model.readHealthOnPhone()
        #expect(await model.deleteHealthFallback())
        #expect(service.healthCopyDeleted == 1)
        #expect(model.healthOnPhone.reading != nil)
        #expect(model.switchStates[.health]?.on == true)
    }
}

@Suite struct HealthTextTests {
    private func entry(_ kind: String, _ value: Double, _ unit: String) -> HealthEntry {
        HealthEntry(kind: kind, amount: .number(value, unit: unit))
    }

    @Test func numbersKeepTheirUnitAndOnlyAsManyDigitsAsHelp() {
        #expect(HealthText.number(64.23) == Double(64.2).formatted())
        #expect(HealthText.number(3482.6) == 3483.formatted())
        #expect(HealthText.number(3.257) == Double(3.26).formatted())
        #expect(HealthText.value(entry("bodyMassIndex", 21.5, "count")) == Double(21.5).formatted())
        #expect(HealthText.value(entry("oxygenSaturation", 97, "%")).hasSuffix("%"))
        #expect(HealthText.value(entry("vo2Max", 41.2, "mL/min·kg")).hasSuffix("mL/min·kg"))
        #expect(HealthText.unitName("mmol<180.1558800000541>/L", kind: "bloodGlucose") == HealthText.unitName("mmol/L", kind: "bloodGlucose"))
        #expect(!HealthText.unitName("mmol<180.1558800000541>/L", kind: "bloodGlucose").contains("180"))
    }

    @Test func everyKindThePageCanShowHasANameInTheAppLanguage() {
        #expect(HealthCatalog.kinds.filter { $0.hasDailyFigure && HealthText.name($0.id) == $0.id }.map(\.id).isEmpty)
    }

    @Test func theWeekRunsFromOldestToTodayAndLongTimesAreShownInHours() {
        let days = (0 ..< 9).map { ago in
            HealthDay(day: PerceptionTime.shift(day: "2026-12-22", by: -ago) ?? "", entries: ago == 2 ? [] : [entry(HealthCatalog.sleep, 420 + Double(ago), "min")])
        }
        let week = HealthWeek(kind: HealthCatalog.sleep, days: days)
        #expect(week.bars.count == 7)
        #expect(week.bars.last?.day == "2026-12-22")
        #expect(week.bars.last?.value == 7)
        #expect(week.bars[4].value == nil)
        #expect(week.unit == L.text("health.hours"))
        #expect(week.drawable)
    }

    @Test func aKindWithNamesInsteadOfNumbersHasNoBars() {
        let days = [HealthDay(day: "2026-12-22", entries: [HealthEntry(kind: "headache", amount: .named(["mild"]))])]
        let week = HealthWeek(kind: "headache", days: days)
        #expect(!week.drawable)
        #expect(week.bars.last?.text?.isEmpty == false)
    }

    @Test func aDayWithoutSleepOrStepsStillSaysWhatItHas() {
        let day = HealthDay(day: "2026-12-21", entries: [entry("bodyMass", 60, "kg")])
        #expect(HealthText.summary(day).contains(HealthText.name("bodyMass")))
        #expect(HealthText.summary(HealthDay(day: "2026-12-21", entries: [])).isEmpty)
    }
}
