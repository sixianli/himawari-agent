#if canImport(HealthKit)
import Foundation
import HealthKit
import HimawariCore

public enum HealthReadError: Error, Equatable {
    case locked
    case failed(code: Int)

    init(_ error: Error) {
        if (error as? HKError)?.code == .errorDatabaseInaccessible {
            self = .locked
        } else {
            self = .failed(code: (error as NSError).code)
        }
    }
}

public final class HealthReader: @unchecked Sendable {
    public static let shared = HealthReader()
    static let readsAtOnce = 12

    let store = HKHealthStore()

    public var isAvailable: Bool { HKHealthStore.isHealthDataAvailable() }

    public func hasAskedForEverything() async -> Bool {
        guard isAvailable else { return false }
        return (try? await store.statusForAuthorizationRequest(toShare: [], read: HealthTypes.readable)) == .unnecessary
    }

    public func ask() async {
        guard isAvailable else { return }
        try? await store.requestAuthorization(toShare: [], read: HealthTypes.readable)
    }

    func units() async throws -> [HKQuantityType: HKUnit] {
        let quantities = HealthTypes.sources.compactMap { $0.type as? HKQuantityType }
        return try await store.preferredUnits(for: Set(quantities))
    }

    func each<Result: Sendable>(_ sources: [HealthSource], read: @escaping @Sendable (HealthSource) async throws -> Result) async throws -> [Result] {
        try await withThrowingTaskGroup(of: (Int, Result?).self) { group in
            var waiting = sources.enumerated().makeIterator()
            var found: [(Int, Result)] = []
            func startNext() {
                guard let (index, source) = waiting.next() else { return }
                group.addTask {
                    do {
                        return (index, try await read(source))
                    } catch let error as HKError where Self.meansNothingToRead(error.code) {
                        return (index, nil)
                    } catch let error as CancellationError {
                        throw error
                    } catch {
                        throw HealthReadError(error)
                    }
                }
            }
            for _ in 0 ..< Self.readsAtOnce { startNext() }
            while let (index, result) = try await group.next() {
                if let result { found.append((index, result)) }
                startNext()
            }
            return found.sorted { $0.0 < $1.0 }.map(\.1)
        }
    }

    static func meansNothingToRead(_ code: HKError.Code) -> Bool {
        switch code {
        case .errorNoData, .errorAuthorizationDenied, .errorAuthorizationNotDetermined: true
        default: false
        }
    }

    func statistics(_ type: HKQuantityType, from: Date, to: Date, anchor: Date, every interval: DateComponents) async throws -> [HKStatistics] {
        let cumulative = type.aggregationStyle == .cumulative
        let descriptor = HKStatisticsCollectionQueryDescriptor(
            predicate: .quantitySample(type: type, predicate: HKQuery.predicateForSamples(withStart: from, end: to)),
            options: cumulative ? .cumulativeSum : [.discreteAverage, .discreteMin, .discreteMax, .mostRecent],
            anchorDate: anchor,
            intervalComponents: interval
        )
        return try await descriptor.result(for: store).statistics().filter { $0.endDate > from && $0.startDate < to }
    }

    func newestSample(_ type: HKQuantityType, from: Date, to: Date) async throws -> Date? {
        try await HKSampleQueryDescriptor(
            predicates: [.quantitySample(type: type, predicate: HKQuery.predicateForSamples(withStart: from, end: to))],
            sortDescriptors: [SortDescriptor(\.endDate, order: .reverse)],
            limit: 1
        ).result(for: store).first?.endDate
    }

    func samples(_ source: HealthSource, from: Date, to: Date, limit: Int? = nil) async throws -> [HKSample] {
        guard let type = source.sampleType else { return [] }
        return try await HKSampleQueryDescriptor(
            predicates: [.sample(type: type, predicate: HKQuery.predicateForSamples(withStart: from, end: to))],
            sortDescriptors: [SortDescriptor(\.startDate, order: .reverse)],
            limit: limit
        ).result(for: store)
    }

    static func number(_ quantity: HKQuantity?, in unit: HKUnit) -> Double? {
        guard let quantity, quantity.is(compatibleWith: unit) else { return nil }
        let value = quantity.doubleValue(for: unit)
        return unit == .percent() ? value * 100 : value
    }
}
#endif
