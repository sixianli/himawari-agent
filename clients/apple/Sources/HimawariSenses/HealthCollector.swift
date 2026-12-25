#if os(iOS)
import Foundation
import HealthKit
import HimawariCore
import HimawariHealth
import UIKit

@MainActor
public final class HealthCollector: SenseCollector {
    public let item = SenseItem.health
    static let quietSeconds: TimeInterval = 60

    private let reader = HealthReader.shared
    private var sink: SenseSink?
    private var unlocked: NSObjectProtocol?
    private var retry: Task<Void, Never>?
    private var running: Task<Void, Never>?
    private var askedAgain = false
    private var lastSaved: Date?

    public init() {}

    public func authorization() async -> SenseAuthorization {
        guard reader.isAvailable else { return .unavailable }
        return await reader.hasAskedForEverything() ? .allowed : .notAsked
    }

    public func requestAuthorization() async -> SenseAuthorization {
        await reader.ask()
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
        running?.cancel()
        running = nil
        lastSaved = nil
        HealthWake.shared.detach()
        sink = nil
    }

    func somethingChanged() async {
        if let lastSaved, running == nil {
            let left = Self.quietSeconds - Date().timeIntervalSince(lastSaved)
            if left > 0 {
                collectLater(after: left)
                return
            }
        }
        await collect()
    }

    func collect() async {
        if let running {
            askedAgain = true
            await running.value
            return
        }
        let task = Task { [weak self] in
            repeat {
                self?.askedAgain = false
                await self?.saveCopy()
            } while self?.askedAgain == true && !Task.isCancelled
        }
        running = task
        await task.value
        if running == task { running = nil }
    }

    private func saveCopy() async {
        guard let sink, let count = sink.healthFallbackDays else { return }
        retry?.cancel()
        retry = nil
        let now = Date()
        do {
            let days = try await reader.days(ending: now, count: count)
            guard self.sink === sink, !Task.isCancelled else { return }
            try await sink.healthFallback?.save(days, readAt: now)
            lastSaved = Date()
            await sink.readProblems.succeeded(.health)
        } catch is CancellationError {
        } catch HealthReadError.locked {
        } catch let HealthReadError.failed(code) {
            await failed("HEALTH_\(code)", sink: sink)
        } catch {
            await failed(ReadRetry.code(error), sink: sink)
        }
    }

    private func failed(_ code: String, sink: SenseSink) async {
        guard self.sink === sink else { return }
        let failures = await sink.readProblems.failed(.health, code: code)
        collectLater(after: ReadRetry.delay(afterFailures: failures))
    }

    private func collectLater(after delay: TimeInterval) {
        guard retry == nil else { return }
        retry = Task { [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled else { return }
            self?.retry = nil
            await self?.collect()
        }
    }
}

@MainActor
public final class HealthWake {
    public static let shared = HealthWake()
    static let enabledKey = "himawari.health.background-delivery"

    private let store = HKHealthStore()
    private var query: HKObserverQuery?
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
        if let query { store.stop(query) }
        query = nil
        store.disableAllBackgroundDelivery { _, _ in }
        let pending = Array(waiting.values)
        waiting.removeAll()
        pending.forEach { $0.call() }
    }

    private func register() {
        guard query == nil, HKHealthStore.isHealthDataAvailable() else { return }
        let query = HKObserverQuery(queryDescriptors: HealthTypes.samples.map { HKQueryDescriptor(sampleType: $0, predicate: nil) }) { @Sendable _, _, completion, error in
            let finished = ObserverCompletion(completion)
            let stopped = error != nil
            Task { @MainActor in
                if stopped {
                    HealthWake.shared.query = nil
                    finished.call()
                } else {
                    await HealthWake.shared.changed(finished)
                }
            }
        }
        self.query = query
        store.execute(query)
        for type in HealthTypes.samples {
            store.enableBackgroundDelivery(for: type, frequency: .hourly) { _, _ in }
        }
    }

    private func changed(_ finished: ObserverCompletion) async {
        if let collector {
            await collector.somethingChanged()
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
