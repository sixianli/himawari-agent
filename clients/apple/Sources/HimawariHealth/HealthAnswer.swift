#if canImport(HealthKit)
import Foundation
import HealthKit
import HimawariCore

public struct HealthQuestion: Sendable {
    public let from: Date
    public let to: Date
    public let kinds: [String]?
    public let each: HealthReading.Step

    public init(from: Date, to: Date, kinds: [String]?, each: HealthReading.Step) {
        self.from = from
        self.to = to
        self.kinds = kinds
        self.each = each
    }
}

extension HealthReader {
    public func answer(_ question: HealthQuestion, within limit: Int?, calendar: Calendar = .current) async throws -> JSONObject {
        let asked = question.kinds.flatMap { $0.isEmpty ? nil : $0 }
        let unknown = asked?.filter { HealthTypes.source($0) == nil } ?? []
        let sources = asked?.compactMap(HealthTypes.source) ?? HealthTypes.sources
        let units = try await readUnits()
        let readAt = Date()
        let most = limit.map { $0 / HealthReading.smallestRowBytes + 1 }
        let found = try await each(sources) { source in
            try await self.rows(source, question: question, units: units, most: most, calendar: calendar)
        }
        let cut = question.each == .sample && found.contains { rows in most.map { rows.count >= $0 } ?? false }
        return HealthReading.answer(Array(found.joined()), readAt: readAt, asked: asked, unknown: unknown, cut: cut, within: limit, calendar: calendar)
    }

    private func rows(_ source: HealthSource, question: HealthQuestion, units: [HKQuantityType: HKUnit], most: Int?, calendar: Calendar) async throws -> [JSONObject] {
        let kind = source.kind
        let (from, to) = (question.from, question.to)
        if case .characteristic = kind.shape {
            return try characteristic(kind.id).map { [["kind": .string(kind.id), "label": .string($0)]] } ?? []
        }
        if case .special(.activitySummary) = kind.shape {
            return try await rings(question, units: units, calendar: calendar)
        }
        if let type = source.type as? HKQuantityType, question.each != .sample {
            guard let unit = units[type] else { return [] }
            let interval: DateComponents
            let anchor: Date
            switch question.each {
            case .day: (interval, anchor) = (DateComponents(day: 1), calendar.startOfDay(for: from))
            case .hour: (interval, anchor) = (DateComponents(hour: 1), calendar.startOfDay(for: from))
            case .total, .sample: (interval, anchor) = (DateComponents(second: max(1, Int(to.timeIntervalSince(from).rounded(.up)))), from)
            }
            let buckets = try await statistics(type, from: from, to: to, anchor: anchor, every: interval).map { Self.bucket($0, unit: unit) }
            return HealthReading.rows(kind.id, unit: unit.unitString, buckets: buckets, each: question.each, calendar: calendar)
        }
        let samples = try await samples(source, from: from, to: to, limit: question.each == .sample ? most : nil)
        let shown = samples.map { Self.sample($0, kind: kind, units: units) }
        return HealthReading.rows(kind.id, samples: shown, each: question.each, from: from, to: to, calendar: calendar)
    }

    static func bucket(_ statistics: HKStatistics, unit: HKUnit) -> HealthReading.Bucket {
        HealthReading.Bucket(
            start: statistics.startDate,
            sum: number(statistics.sumQuantity(), in: unit),
            average: number(statistics.averageQuantity(), in: unit),
            minimum: number(statistics.minimumQuantity(), in: unit),
            maximum: number(statistics.maximumQuantity(), in: unit),
            latest: number(statistics.mostRecentQuantity(), in: unit),
            latestAt: statistics.mostRecentQuantityDateInterval()?.end
        )
    }

    static func sample(_ sample: HKSample, kind: HealthKind, units: [HKQuantityType: HKUnit]) -> HealthReading.Sample {
        var label: String?
        var details: JSONObject = [:]
        switch sample {
        case let sample as HKQuantitySample:
            if let unit = units[sample.quantityType], let value = number(sample.quantity, in: unit) {
                details = ["value": .number(HealthReading.rounded(value)), "unit": .string(unit.unitString)]
            }
        case let sample as HKCategorySample:
            label = kind.valueNames[sample.value]
        case let workout as HKWorkout:
            label = HealthFigures.workoutName(Int(workout.workoutActivityType.rawValue))
            for (type, statistics) in workout.allStatistics {
                guard let id = HealthTypes.sources.first(where: { $0.type == type })?.kind.id, let unit = units[type] else { continue }
                let quantity = type.aggregationStyle == .cumulative ? statistics.sumQuantity() : statistics.averageQuantity()
                if let value = number(quantity, in: unit) { details[id] = .string("\(HealthReading.rounded(value)) \(unit.unitString)") }
            }
        case let mood as HKStateOfMind:
            label = HealthCatalog.moodValences[mood.valenceClassification.rawValue]
            details = [
                "valence": .number(HealthReading.rounded(mood.valence)),
                "mood": .string(HealthCatalog.moodKinds[mood.kind.rawValue] ?? ""),
                "feelings": .array(mood.labels.compactMap { HealthCatalog.moodLabels[$0.rawValue] }.map(DeviceActionValue.string)),
                "about": .array(mood.associations.compactMap { HealthCatalog.moodAssociations[$0.rawValue] }.map(DeviceActionValue.string)),
            ]
        case let recording as HKElectrocardiogram:
            label = classification(recording.classification)
            if let rate = number(recording.averageHeartRate, in: HKUnit.count().unitDivided(by: .minute())) {
                details = ["averageHeartRate": .number(rate.rounded())]
            }
        default:
            if let score = score(sample) { details = ["value": .number(Double(score))] }
        }
        return HealthReading.Sample(start: sample.startDate, end: span(sample).end, label: label, details: details)
    }

    static func classification(_ classification: HKElectrocardiogram.Classification) -> String {
        switch classification {
        case .sinusRhythm: "sinusRhythm"
        case .atrialFibrillation: "atrialFibrillation"
        case .inconclusiveLowHeartRate: "inconclusiveLowHeartRate"
        case .inconclusiveHighHeartRate: "inconclusiveHighHeartRate"
        case .inconclusivePoorReading: "inconclusivePoorReading"
        case .inconclusiveOther: "inconclusiveOther"
        case .notSet: "notSet"
        case .unrecognized: "unrecognized"
        @unknown default: "unrecognized"
        }
    }

    private func rings(_ question: HealthQuestion, units: [HKQuantityType: HKUnit], calendar: Calendar) async throws -> [JSONObject] {
        guard question.each != .hour, question.each != .sample else { return [] }
        var gregorian = Calendar(identifier: .gregorian)
        gregorian.timeZone = calendar.timeZone
        let parts: (Date) -> DateComponents = { date in
            var components = gregorian.dateComponents([.era, .year, .month, .day], from: date)
            components.calendar = gregorian
            return components
        }
        let last = question.to.addingTimeInterval(-1)
        let summaries = try await HKActivitySummaryQueryDescriptor(predicate: HKQuery.predicate(forActivitySummariesBetweenStart: parts(question.from), end: parts(last))).result(for: store)
        let energy = units[HKQuantityType(.activeEnergyBurned)] ?? .kilocalorie()
        return summaries.compactMap { summary -> (Date, JSONObject)? in
            guard let day = gregorian.date(from: summary.dateComponents(for: gregorian)) else { return nil }
            var row: JSONObject = ["kind": .string(HealthSpecialKind.activitySummary.rawValue), "start": .string(DeviceActionTime.localText(day, in: calendar.timeZone)), "unit": .string(energy.unitString)]
            let numbers: [(String, HKQuantity?, HKUnit)] = [
                ("move", summary.activeEnergyBurned, energy), ("moveGoal", summary.activeEnergyBurnedGoal, energy),
                ("exerciseMinutes", summary.appleExerciseTime, .minute()), ("exerciseMinutesGoal", summary.exerciseTimeGoal, .minute()),
                ("standHours", summary.appleStandHours, .count()), ("standHoursGoal", summary.standHoursGoal, .count()),
            ]
            for (name, quantity, unit) in numbers {
                if let value = Self.number(quantity, in: unit) { row[name] = .number(value.rounded()) }
            }
            return (day, row)
        }.sorted { $0.0 > $1.0 }.map(\.1)
    }

    func characteristic(_ id: String) throws -> String? {
        switch id {
        case "biologicalSex":
            switch try store.biologicalSex().biologicalSex {
            case .female: "female"
            case .male: "male"
            case .other: "other"
            case .notSet: nil
            @unknown default: nil
            }
        case "bloodType":
            switch try store.bloodType().bloodType {
            case .aPositive: "A+"
            case .aNegative: "A-"
            case .bPositive: "B+"
            case .bNegative: "B-"
            case .abPositive: "AB+"
            case .abNegative: "AB-"
            case .oPositive: "O+"
            case .oNegative: "O-"
            case .notSet: nil
            @unknown default: nil
            }
        case "dateOfBirth":
            HealthReading.birthday(try store.dateOfBirthComponents())
        case "fitzpatrickSkinType":
            switch try store.fitzpatrickSkinType().skinType {
            case .notSet: nil
            case let type: "type \(type.rawValue)"
            }
        case "wheelchairUse":
            switch try store.wheelchairUse().wheelchairUse {
            case .yes: "yes"
            case .no: "no"
            case .notSet: nil
            @unknown default: nil
            }
        case "activityMoveMode":
            switch try store.activityMoveMode().activityMoveMode {
            case .activeEnergy: "activeEnergy"
            case .appleMoveTime: "appleMoveTime"
            @unknown default: nil
            }
        default: nil
        }
    }

    public static let readableCharacteristics: Set<String> = ["biologicalSex", "bloodType", "dateOfBirth", "fitzpatrickSkinType", "wheelchairUse", "activityMoveMode"]
}
#endif
