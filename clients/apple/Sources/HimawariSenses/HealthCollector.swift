#if os(iOS)
import Foundation
import HealthKit
import HimawariCore
import UIKit

@MainActor
public final class HealthCollector: SenseCollector {
    public let item = SenseItem.health
    static let nextDayName = "health-next-day"
    static let workoutAnchorName = "health-workout-anchor"
    static let sampleTypes: [HKSampleType] = [HKQuantityType(.stepCount), HKQuantityType(.restingHeartRate), HKCategoryType(.sleepAnalysis), HKObjectType.workoutType()]

    private let store = HKHealthStore()
    private var sink: SenseSink?
    private var failure: Error?
    private var unlocked: NSObjectProtocol?
    private var retry: Task<Void, Never>?

    public init() {}

    private var readTypes: Set<HKObjectType> { Set(Self.sampleTypes.map { $0 as HKObjectType }) }

    public func authorization() async -> SenseAuthorization {
        guard HKHealthStore.isHealthDataAvailable() else { return .unavailable }
        let status = try? await store.statusForAuthorizationRequest(toShare: [], read: readTypes)
        return status == .unnecessary ? .allowed : .notAsked
    }

    public func requestAuthorization() async -> SenseAuthorization {
        guard HKHealthStore.isHealthDataAvailable() else { return .unavailable }
        try? await store.requestAuthorization(toShare: [], read: readTypes)
        return await authorization()
    }

    public func start(_ sink: SenseSink) {
        self.sink = sink
        HealthWake.shared.attach(self)
        unlocked = NotificationCenter.default.addObserver(forName: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in await self?.collect() }
        }
        Task { await collect() }
    }

    public func stop() {
        if let unlocked { NotificationCenter.default.removeObserver(unlocked) }
        unlocked = nil
        retry?.cancel()
        retry = nil
        HealthWake.shared.detach()
        if let sink {
            try? sink.localStore.write(Self.nextDayName, nil)
            try? sink.localStore.write(Self.workoutAnchorName, nil)
        }
        sink = nil
    }

    func collect() async {
        guard let sink, let collection = sink.healthCollection else { return }
        let calendar = Calendar.current
        let now = Date()
        retry?.cancel()
        retry = nil
        failure = nil
        let days = HealthDays.due(next: loadDate(Self.nextDayName), now: now, backfillDays: collection.backfillDays, settleHours: collection.settleHours, calendar: calendar)
        var complete = true
        for day in days {
            guard let summary = await summarize(day, calendar: calendar) else {
                complete = false
                break
            }
            guard let observation = SenseObservations.healthDay(summary) else { continue }
            let kept = await sink.keep(observation, id: SenseRecordBuilder.stableId(["health", "day", HealthDays.key(day, calendar: calendar)]), captureSource: SenseRecordBuilder.sensorSource)
            guard kept, self.sink === sink else {
                complete = false
                break
            }
            if let next = calendar.date(byAdding: .day, value: 1, to: day) { saveDate(next, Self.nextDayName) }
        }
        let since = calendar.date(byAdding: .day, value: -collection.backfillDays, to: calendar.startOfDay(for: now)) ?? now
        let workouts = complete ? await collectWorkouts(from: since) : false
        if complete, workouts, self.sink === sink {
            await sink.readProblems.succeeded(.health)
        } else if let failure, self.sink === sink {
            await failed(failure, sink: sink)
        }
    }

    private func failed(_ error: Error, sink: SenseSink) async {
        let code = (error as? HKError)?.code
        if code == .errorDatabaseInaccessible { return }
        if code == .errorAuthorizationDenied || code == .errorAuthorizationNotDetermined { return }
        let failures = await sink.readProblems.failed(.health, code: "HEALTH_\((error as NSError).code)")
        let delay = ReadRetry.delay(afterFailures: failures)
        retry = Task { [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled else { return }
            await self?.collect()
        }
    }

    private func summarize(_ day: Date, calendar: Calendar) async -> HealthDaySummary? {
        guard let end = calendar.date(byAdding: .day, value: 1, to: day), let window = HealthDays.sleepWindow(day: day, calendar: calendar) else { return nil }
        let daytime = HKQuery.predicateForSamples(withStart: day, end: end)
        do {
            let steps = try await statistic(.stepCount, options: .cumulativeSum, predicate: daytime)?.sumQuantity()?.doubleValue(for: .count())
            let resting = try await statistic(.restingHeartRate, options: .discreteAverage, predicate: daytime)?.averageQuantity()?.doubleValue(for: HKUnit.count().unitDivided(by: .minute()))
            let night = try await asleep(in: window)
            return HealthDaySummary(
                noon: HealthDays.noon(of: day, calendar: calendar),
                asleepMinutes: night?.asleepMinutes,
                bedAt: night?.bedAt,
                wakeAt: night?.wakeAt,
                steps: steps.map { Int($0.rounded()) }.flatMap { $0 > 0 ? $0 : nil },
                restingHeartRate: resting.map { Int($0.rounded()) }
            )
        } catch {
            failure = error
            return nil
        }
    }

    private func statistic(_ identifier: HKQuantityTypeIdentifier, options: HKStatisticsOptions, predicate: NSPredicate) async throws -> HKStatistics? {
        let descriptor = HKStatisticsQueryDescriptor(predicate: .quantitySample(type: HKQuantityType(identifier), predicate: predicate), options: options)
        do {
            return try await descriptor.result(for: store)
        } catch let error as HKError where error.code == .errorNoData {
            return nil
        }
    }

    private func asleep(in window: DateInterval) async throws -> HealthNight? {
        let overlapping = HKQuery.predicateForSamples(withStart: window.start, end: window.end)
        let descriptor = HKSampleQueryDescriptor(predicates: [.categorySample(type: HKCategoryType(.sleepAnalysis), predicate: overlapping)], sortDescriptors: [])
        let asleepValues = Set(HKCategoryValueSleepAnalysis.allAsleepValues.map(\.rawValue))
        let intervals = try await descriptor.result(for: store)
            .filter { asleepValues.contains($0.value) }
            .map { DateInterval(start: $0.startDate, end: $0.endDate) }
        return HealthDays.night(intervals, window: window)
    }

    private func collectWorkouts(from start: Date) async -> Bool {
        guard let sink else { return false }
        let workouts = HKAnchoredObjectQueryDescriptor(predicates: [.workout(HKQuery.predicateForSamples(withStart: start, end: nil))], anchor: anchor(Self.workoutAnchorName))
        let found: HKAnchoredObjectQueryDescriptor<HKWorkout>.Result
        do {
            found = try await workouts.result(for: store)
        } catch {
            failure = error
            return false
        }
        for workout in found.addedSamples {
            let observation = SenseObservations.workout(minutes: (workout.duration / 60).rounded(), start: workout.startDate, end: workout.endDate, workoutType: Self.name(workout.workoutActivityType))
            let kept = await sink.keep(observation, id: SenseRecordBuilder.stableId(["health", "workout", workout.uuid.uuidString]), captureSource: SenseRecordBuilder.sensorSource)
            if !kept { return false }
        }
        save(found.newAnchor, Self.workoutAnchorName)
        return true
    }

    private func anchor(_ name: String) -> HKQueryAnchor? {
        sink?.localStore.read(name).flatMap { try? NSKeyedUnarchiver.unarchivedObject(ofClass: HKQueryAnchor.self, from: $0) }
    }

    private func save(_ anchor: HKQueryAnchor, _ name: String) {
        guard let data = try? NSKeyedArchiver.archivedData(withRootObject: anchor, requiringSecureCoding: true) else { return }
        try? sink?.localStore.write(name, data)
    }

    static func name(_ type: HKWorkoutActivityType) -> String {
        String(describing: type)
    }

    private func loadDate(_ name: String) -> Date? {
        sink?.localStore.read(name).flatMap { String(data: $0, encoding: .utf8) }.flatMap(Double.init).map(Date.init(timeIntervalSince1970:))
    }

    private func saveDate(_ date: Date, _ name: String) {
        try? sink?.localStore.write(name, Data(String(date.timeIntervalSince1970).utf8))
    }
}

@MainActor
public final class HealthWake {
    public static let shared = HealthWake()
    static let enabledKey = "himawari.health.background-delivery"

    private let store = HKHealthStore()
    private var queries: [HKQuery] = []
    private weak var collector: HealthCollector?
    private var waiting: [Int: ObserverCompletion] = [:]
    private var next = 0

    public static func install() {
        guard UserDefaults.standard.bool(forKey: enabledKey) else { return }
        shared.register()
    }

    func attach(_ collector: HealthCollector) {
        UserDefaults.standard.set(true, forKey: Self.enabledKey)
        self.collector = collector
        register()
        let pending = Array(waiting.values)
        waiting.removeAll()
        guard !pending.isEmpty else { return }
        Task {
            await collector.collect()
            pending.forEach { $0.call() }
        }
    }

    func detach() {
        UserDefaults.standard.set(false, forKey: Self.enabledKey)
        collector = nil
        queries.forEach(store.stop)
        queries.removeAll()
        store.disableAllBackgroundDelivery { _, _ in }
        let pending = Array(waiting.values)
        waiting.removeAll()
        pending.forEach { $0.call() }
    }

    private func register() {
        guard queries.isEmpty, HKHealthStore.isHealthDataAvailable() else { return }
        for type in HealthCollector.sampleTypes {
            let query = HKObserverQuery(sampleType: type, predicate: nil) { @Sendable _, completion, _ in
                let finished = ObserverCompletion(completion)
                Task { @MainActor in await HealthWake.shared.changed(finished) }
            }
            store.execute(query)
            queries.append(query)
            store.enableBackgroundDelivery(for: type, frequency: .hourly) { _, _ in }
        }
    }

    private func changed(_ finished: ObserverCompletion) async {
        if let collector {
            await collector.collect()
            finished.call()
            return
        }
        next += 1
        let id = next
        waiting[id] = finished
        try? await Task.sleep(for: .seconds(25))
        waiting.removeValue(forKey: id)?.call()
    }
}

struct ObserverCompletion: @unchecked Sendable {
    let call: () -> Void

    init(_ call: @escaping () -> Void) {
        self.call = call
    }
}
#endif
