#if canImport(HealthKit)
import Foundation
import HealthKit
import HimawariCore

extension HealthReader {
    public func days(ending now: Date, count: Int, skipping skipped: Int = 0, calendar: Calendar = .current) async throws -> [HealthDay] {
        let days = Array(HealthFigures.days(ending: now, count: skipped + count, calendar: calendar).dropFirst(skipped))
        guard let newest = days.first, let oldest = days.last else { return [] }
        let units = try await readUnits()
        let span = DateInterval(start: oldest.start, end: newest.end)
        let entries = try await each(HealthTypes.sources.filter(\.kind.hasDailyFigure)) { source in
            try await self.entries(source, days: days, span: span, units: units, now: now, calendar: calendar)
        }
        var byDay: [Date: [HealthEntry]] = [:]
        for (day, entry) in entries.joined() { byDay[day, default: []].append(entry) }
        return days.map { HealthDay(day: HealthDays.key($0.start, calendar: calendar), entries: byDay[$0.start] ?? []) }
    }

    public func hasAnything(before day: Date) async throws -> Bool {
        let found = try await each(HealthTypes.sources.filter(\.kind.hasDailyFigure)) { source -> Bool in
            guard let type = source.sampleType else { return false }
            return try await !HKSampleQueryDescriptor(
                predicates: [.sample(type: type, predicate: HKQuery.predicateForSamples(withStart: nil, end: day, options: .strictEndDate))],
                sortDescriptors: [],
                limit: 1
            ).result(for: self.store).isEmpty
        }
        return found.contains(true)
    }

    func readUnits() async throws -> [HKQuantityType: HKUnit] {
        do {
            return try await units()
        } catch {
            throw HealthReadError(error)
        }
    }

    private func entries(_ source: HealthSource, days: [DateInterval], span: DateInterval, units: [HKQuantityType: HKUnit], now: Date, calendar: Calendar) async throws -> [(Date, HealthEntry)] {
        let kind = source.kind
        if let type = source.type as? HKQuantityType {
            guard let unit = units[type] else { return [] }
            return try await quantities(kind, type: type, unit: unit, span: span, now: now, calendar: calendar)
        }
        if kind.id == HealthCatalog.sleep {
            let start = calendar.date(byAdding: .hour, value: HealthDays.sleepDayStartHour, to: span.start) ?? span.start
            let spans = try await samples(source, from: start, to: span.end).map(Self.span)
            return days.compactMap { day in HealthFigures.sleep(spans, day: day.start, calendar: calendar).map { (day.start, $0) } }
        }
        let found = try await samples(source, from: span.start, to: span.end)
        guard !found.isEmpty else { return [] }
        return days.compactMap { day in Self.entry(kind, samples: found, day: day).map { (day.start, $0) } }
    }

    private func quantities(_ kind: HealthKind, type: HKQuantityType, unit: HKUnit, span: DateInterval, now: Date, calendar: Calendar) async throws -> [(Date, HealthEntry)] {
        let today = calendar.startOfDay(for: now)
        let cumulative = type.aggregationStyle == .cumulative
        var entries: [(Date, HealthEntry)] = []
        for statistics in try await statistics(type, from: span.start, to: span.end, anchor: span.start, every: DateComponents(day: 1)) {
            let day = calendar.startOfDay(for: statistics.startDate)
            let isToday = day == today
            let quantity = cumulative ? statistics.sumQuantity() : isToday ? statistics.mostRecentQuantity() : statistics.averageQuantity()
            guard let value = Self.number(quantity, in: unit) else { continue }
            var at: Date?
            if isToday { at = cumulative ? try await newestSample(type, from: day, to: span.end) : statistics.mostRecentQuantityDateInterval()?.end }
            entries.append((day, HealthEntry(kind: kind.id, amount: .number(value, unit: unit.unitString), at: at)))
        }
        return entries
    }

    static func entry(_ kind: HealthKind, samples: [HKSample], day: DateInterval) -> HealthEntry? {
        switch kind.shape {
        case .category:
            return HealthFigures.category(kind, spans: samples.map(span), day: day)
        case .special(.workout):
            return HealthFigures.workouts(samples.map(span), day: day)
        case .special(.stateOfMind):
            guard let latest = newest(samples, in: day) as? HKStateOfMind else { return nil }
            return HealthEntry(kind: kind.id, amount: .named([HealthCatalog.moodValences[latest.valenceClassification.rawValue] ?? "neutral"]), at: latest.endDate)
        case .assessment:
            guard let latest = newest(samples, in: day), let score = score(latest) else { return nil }
            return HealthEntry(kind: kind.id, amount: .number(Double(score), unit: HealthFigures.score), at: latest.endDate)
        case .special, .quantity, .characteristic:
            return HealthFigures.counted(kind.id, times: samples.map(\.startDate), day: day)
        }
    }

    static func newest(_ samples: [HKSample], in day: DateInterval) -> HKSample? {
        samples.filter { $0.startDate >= day.start && $0.startDate < day.end }.max { $0.startDate < $1.startDate }
    }

    static func score(_ sample: HKSample) -> Int? {
        (sample as? HKScoredAssessment)?.score
    }

    static func span(_ sample: HKSample) -> HealthSpan {
        let value = (sample as? HKCategorySample)?.value ?? (sample as? HKWorkout).map { Int($0.workoutActivityType.rawValue) } ?? 0
        let end = (sample as? HKWorkout).map { $0.startDate.addingTimeInterval($0.duration) } ?? sample.endDate
        return HealthSpan(start: sample.startDate, end: end, value: value)
    }
}
#endif
