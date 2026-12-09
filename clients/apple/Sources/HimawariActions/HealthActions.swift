#if os(iOS) && canImport(HealthKit)
import Foundation
import HealthKit
import HimawariCore

public struct HealthPermission: DevicePermission {
    static let readTypes: Set<HKObjectType> = [HKQuantityType(.stepCount), HKQuantityType(.restingHeartRate), HKCategoryType(.sleepAnalysis), HKObjectType.workoutType()]

    public var id: String { "health" }
    public var name: LocalizedLine { line("健康", "Health", "ヘルスケア") }
    public var settingsPath: LocalizedLine { SettingsPath.app }
    public var shownToOwner: Bool { false }
    public var purpose: LocalizedLine {
        line("你问今天走了多少、昨晚几点睡着这类细节时，Himawari 当场从这台 iPhone 的“健康”里读，读完不存。",
             "When you ask about today's steps or last night's sleep, Himawari reads Health on this iPhone right then and keeps nothing.",
             "今日の歩数や昨夜の睡眠を聞くと、この iPhone の「ヘルスケア」をその場で読み、保存はしません。")
    }

    public func status() async -> DevicePermissionStatus {
        guard HKHealthStore.isHealthDataAvailable() else { return .unavailable }
        let asked = try? await HKHealthStore().statusForAuthorizationRequest(toShare: [], read: Self.readTypes)
        return asked == .unnecessary ? .authorized : .notDetermined
    }

    public func request() async -> DevicePermissionStatus {
        guard HKHealthStore.isHealthDataAvailable() else { return .unavailable }
        try? await HKHealthStore().requestAuthorization(toShare: [], read: Self.readTypes)
        return await status()
    }
}

public final class HealthActions: DeviceActionHandler, @unchecked Sendable {
    public let names = ["health.read"]
    public let readOnly: Set<String> = ["health.read"]
    public let permission: DevicePermission = HealthPermission()
    private let store = HKHealthStore()

    public init() {}

    public func snapshot(_ delivery: DeviceActionDelivery) async throws -> JSONObject? { [:] }

    public func perform(_ delivery: DeviceActionDelivery) async throws -> JSONObject {
        let from = try delivery.args.localDate("from")
        let to = try delivery.args.localDate("to").addingTimeInterval(60)
        guard to > from else { throw DeviceActionFailure(.badArguments) }
        let span = HKQuery.predicateForSamples(withStart: from, end: to)
        let calendar = Calendar.current
        let dayStart = calendar.startOfDay(for: from)
        do {
            let steps = try await buckets(.stepCount, options: .cumulativeSum, predicate: span, anchor: dayStart, every: DateComponents(hour: 1), from: from, to: to) {
                $0.sumQuantity()?.doubleValue(for: .count())
            }
            let resting = try await buckets(.restingHeartRate, options: .discreteAverage, predicate: span, anchor: dayStart, every: DateComponents(day: 1), from: from, to: to) {
                $0.averageQuantity()?.doubleValue(for: HKUnit.count().unitDivided(by: .minute()))
            }
            let sleep = try await HKSampleQueryDescriptor(predicates: [.categorySample(type: HKCategoryType(.sleepAnalysis), predicate: span)], sortDescriptors: [SortDescriptor(\.startDate)])
                .result(for: store)
                .map { HealthReading.Span(start: $0.startDate, end: $0.endDate, name: Self.stage($0.value)) }
            let workouts = try await HKSampleQueryDescriptor(predicates: [.workout(span)], sortDescriptors: [SortDescriptor(\.startDate)])
                .result(for: store)
                .map { HealthReading.Span(start: $0.startDate, end: $0.endDate, name: String(describing: $0.workoutActivityType)) }
            let rows = HealthReading.entries(steps: steps, restingHeartRate: resting, sleep: sleep, workouts: workouts)
            return DeviceActionListing.fit(rows, as: "entries", within: delivery.resultMaximumBytes)
        } catch let error as HKError where error.code == .errorDatabaseInaccessible {
            throw DeviceActionFailure(.system("HEALTH_LOCKED"))
        }
    }

    public func readBack(_ delivery: DeviceActionDelivery, made: JSONObject?) async throws -> DeviceActionReading {
        .unreadable
    }

    private func buckets(_ identifier: HKQuantityTypeIdentifier, options: HKStatisticsOptions, predicate: NSPredicate, anchor: Date, every interval: DateComponents, from: Date, to: Date, value: (HKStatistics) -> Double?) async throws -> [HealthReading.Hourly] {
        let descriptor = HKStatisticsCollectionQueryDescriptor(
            predicate: .quantitySample(type: HKQuantityType(identifier), predicate: predicate),
            options: options,
            anchorDate: anchor,
            intervalComponents: interval
        )
        let collection: HKStatisticsCollection
        do {
            collection = try await descriptor.result(for: store)
        } catch let error as HKError where error.code == .errorNoData {
            return []
        }
        return collection.statistics()
            .filter { $0.endDate > from && $0.startDate < to }
            .compactMap { statistics in value(statistics).map { HealthReading.Hourly(start: statistics.startDate, value: Int($0.rounded())) } }
    }

    static func stage(_ raw: Int) -> String {
        switch HKCategoryValueSleepAnalysis(rawValue: raw) {
        case .inBed: "inBed"
        case .awake: "awake"
        case .asleepCore: "core"
        case .asleepDeep: "deep"
        case .asleepREM: "rem"
        default: "asleep"
        }
    }
}
#endif
