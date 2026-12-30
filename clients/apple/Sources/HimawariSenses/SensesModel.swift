import Foundation
import HimawariCore
import Observation
import os

public enum SenseDayLoad: Equatable {
    case loading
    case loaded(PerceptionDaySnapshot)
    case failed
}

public enum HealthLoad: Equatable {
    case loading
    case loaded(HealthOverviewSnapshot)
    case failed
}

public struct HealthOnPhone: Equatable {
    public var reading: HealthPhoneReading?
    public var problem: HealthPhoneProblem?
    public var busy = false
}

public enum SenseScreen: Equatable {
    case intro
    case denied
    case detail
}

@MainActor
@Observable
public final class SensesModel {
    public private(set) var authorizations: [SenseItem: SenseAuthorization] = [:]
    public private(set) var switchStates: [SenseItem: SenseSwitchState] = [:]
    public private(set) var status: PerceptionStatusSnapshot?
    public private(set) var days: [SenseItem: SenseDayLoad] = [:]
    public private(set) var health: HealthLoad?
    public private(set) var healthOnPhone = HealthOnPhone()
    public private(set) var photoReading: PhotoReadingStatus?
    public private(set) var mirrorCounts: [SenseItem: Int] = [:]
    public private(set) var always: [SenseItem: Bool] = [:]
    public private(set) var working: SenseItem?
    public var notice: String?

    public let places: PlacesModel
    @ObservationIgnored let service: SensesService
    @ObservationIgnored private let switches: SenseSwitches

    @ObservationIgnored public var authorizationChanged: (() -> Void)?
    @ObservationIgnored public var roundOpener: (@MainActor (PerceptionUseView) -> (@MainActor () -> Void)?)?

    public init(service: SensesService, store: LocalStore) {
        self.service = service
        places = PlacesModel(service: service)
        switches = SenseSwitches(store: store)
        for item in SenseItem.allCases { switchStates[item] = switches.state(item) }
    }

    public var items: [SenseItem] { SenseItem.allCases }

    public func state(_ item: SenseItem) -> SenseState {
        SenseStateRule.state(
            item: item,
            switchedOn: switchStates[item]?.on ?? false,
            authorization: authorizations[item] ?? .notAsked,
            server: service.server
        )
    }

    func collecting(_ item: SenseItem) -> Bool {
        let state = state(item)
        return state == .on || state == .serverPaused
    }

    public func screen(_ item: SenseItem) -> SenseScreen {
        switch authorizations[item] ?? .notAsked {
        case .denied, .restricted, .unavailable: return .denied
        case .notAsked: return switchStates[item]?.introSeen == true ? .detail : .intro
        case .allowed, .limited:
            let switchState = switchStates[item] ?? SenseSwitchState()
            return switchState.on || switchState.introSeen ? .detail : .intro
        }
    }

    public func serverCopyRemovable(_ item: SenseItem) -> Bool {
        guard item.isMirror, !(switchStates[item]?.on ?? false) else { return false }
        return (mirrorCounts[item] ?? 0) > 0
    }

    static let healthDaysAtOnce = 30

    public var healthFallbackDays: Int? { service.healthFallbackDays }

    public var canDelete: Bool { service.operations.contains(SenseOperation.deleteRecords) }

    public func retention(_ item: SenseItem) -> PerceptionRetentionSetting? {
        status?.retention(item.retentionKey)
    }

    public func configuredRetention(_ item: SenseItem) -> Int? {
        item.retentionKey.flatMap { service.configuredRetention($0) }
    }

    public func refresh() async {
        for item in items {
            authorizations[item] = await service.authorization(item)
            always[item] = service.alwaysAllowed(item)
        }
        for item in items where switchStates[item]?.on == true && authorizations[item] == .notAsked {
            authorizations[item] = await service.requestAuthorization(item)
        }
        if authorizations[.photos] == .denied { await forgetPhotos() }
        await reloadStatus()
        for item in items where item.isMirror {
            if let count = await service.mirrorCount(item) { mirrorCounts[item] = count }
        }
        await resume()
        await service.retryWaiting()
    }

    public func resume() async {
        for item in items { await reconcile(item) }
    }

    private func reconcile(_ item: SenseItem) async {
        switch state(item) {
        case .on:
            if service.server != nil { service.start(item) }
        case .off, .systemDenied, .serverUnsupported:
            await service.stop(item)
        case .serverPaused:
            break
        }
    }

    public func suspend() {
        let service = service
        Task {
            for item in SenseItem.allCases { await service.stop(item) }
        }
    }

    private func reloadStatus() async {
        status = try? await service.status()
    }

    @discardableResult
    public func loadDay(_ item: SenseItem) async -> Bool {
        guard !item.isMirror else {
            if let count = await service.mirrorCount(item) { mirrorCounts[item] = count }
            return true
        }
        if days[item] == nil || days[item] == .failed { days[item] = .loading }
        do {
            days[item] = .loaded(try await service.day(item))
            return true
        } catch {
            if case .loaded = days[item] { return false }
            days[item] = .failed
            return false
        }
    }

    public func keepDayLoaded(_ item: SenseItem, wait: (TimeInterval) async throws -> Void = { try await Task.sleep(for: .seconds($0)) }) async {
        await ReadRetry.keepTrying(wait: wait) { await loadDay(item) }
    }

    @discardableResult
    public func loadHealth() async -> Bool {
        if health == nil || health == .failed { health = .loading }
        do {
            health = .loaded(try await service.health())
            return true
        } catch {
            if case .loaded = health { return false }
            health = .failed
            return false
        }
    }

    public func keepHealthLoaded(wait: (TimeInterval) async throws -> Void = { try await Task.sleep(for: .seconds($0)) }) async {
        await ReadRetry.keepTrying(wait: wait) { await loadHealth() }
    }

    public func readHealthOnPhone() async {
        guard switchStates[.health]?.on == true, !healthOnPhone.busy else { return }
        healthOnPhone.busy = true
        defer { healthOnPhone.busy = false }
        do {
            let fresh = try await service.readHealth(skipping: 0, count: Self.healthDaysAtOnce)
            let oldest = fresh.days.last?.day ?? ""
            let earlier = healthOnPhone.reading?.days.filter { $0.day < oldest } ?? []
            healthOnPhone.reading = HealthPhoneReading(
                readAt: fresh.readAt,
                days: fresh.days + earlier,
                hasEarlier: earlier.isEmpty ? fresh.hasEarlier : healthOnPhone.reading?.hasEarlier ?? false
            )
            healthOnPhone.problem = nil
            await service.shareHealth(fresh)
        } catch where Task.isCancelled || error is CancellationError {
        } catch {
            healthOnPhone.problem = error as? HealthPhoneProblem ?? .unreadable
        }
        await loadHealth()
    }

    public func readEarlierHealthOnPhone() async {
        guard let reading = healthOnPhone.reading, reading.hasEarlier, !healthOnPhone.busy else { return }
        healthOnPhone.busy = true
        defer { healthOnPhone.busy = false }
        do {
            let earlier = try await service.readHealth(skipping: reading.days.count, count: Self.healthDaysAtOnce)
            let known = Set(reading.days.map(\.day))
            healthOnPhone.reading = HealthPhoneReading(
                readAt: reading.readAt,
                days: reading.days + earlier.days.filter { !known.contains($0.day) },
                hasEarlier: earlier.hasEarlier
            )
        } catch where Task.isCancelled || error is CancellationError {
        } catch {
            healthOnPhone.problem = error as? HealthPhoneProblem ?? .unreadable
        }
    }

    public func deleteHealthFallback() async -> Bool {
        guard working == nil else { return false }
        working = .health
        defer { working = nil }
        do {
            try await service.deleteHealthFallback()
        } catch {
            notice = L.text("detail.failed")
            return false
        }
        await loadHealth()
        return true
    }

    private static let logger = Logger(subsystem: Bundle.main.bundleIdentifier ?? "himawari", category: "senses")

    public func turnOn(_ item: SenseItem) async {
        Self.logger.notice("turnOn \(item.rawValue, privacy: .public) working=\(self.working?.rawValue ?? "none", privacy: .public)")
        guard working == nil else { return }
        working = item
        defer {
            working = nil
            Self.logger.notice("turnOn finished \(item.rawValue, privacy: .public) state=\(String(describing: self.state(item)), privacy: .public) authorization=\(self.authorizations[item]?.rawValue ?? "none", privacy: .public) on=\(self.switchStates[item]?.on ?? false)")
        }
        var authorization = await service.authorization(item)
        if authorization == .notAsked || authorization == .denied { authorization = await service.requestAuthorization(item) }
        update(item) { $0.introSeen = true }
        let previous = authorizations[item]
        authorizations[item] = authorization
        if previous != authorization { authorizationChanged?() }
        always[item] = service.alwaysAllowed(item)
        guard authorization == .allowed || authorization == .limited else {
            if authorization == .notAsked { notice = L.format("detail.notOn.notAsked", item.name) }
            return
        }
        if let sense = item.serverSense, let server = service.server, !server.allows(item) {
            if status == nil { await reloadStatus() }
            guard let status else {
                notice = L.text("detail.failed")
                return
            }
            do {
                try await service.setSense(sense, enabled: true, revision: status.revision, reason: L.format("intro.serverReason", item.name))
            } catch SensesGatewayError.confirmationCancelled {
                return
            } catch {
                notice = L.text("detail.failed")
                return
            }
            await service.refreshServer()
            await reloadStatus()
        }
        update(item) { $0.on = true }
        await reconcile(item)
        if let reason = Self.notOnReason(state(item)) {
            notice = L.format(reason, item.name)
        }
    }

    static func notOnReason(_ state: SenseState) -> String? {
        switch state {
        case .on, .serverPaused: nil
        case .systemDenied: "detail.notOn.systemDenied"
        case .serverUnsupported: "detail.notOn.unsupported"
        case .off: "detail.notOn.off"
        }
    }

    public func turnOff(_ item: SenseItem) async {
        update(item) { $0.on = false }
        await service.stop(item)
        if item == .photos { await forgetPhotos() }
        guard item == .health else { return }
        healthOnPhone = HealthOnPhone()
        await service.switchOffHealth()
        await loadHealth()
    }

    public func loadPhotoReading() async {
        photoReading = await service.photoReading()
    }

    private func forgetPhotos() async {
        await service.forgetPhotos()
        photoReading = nil
    }

    public func setSwitch(_ item: SenseItem, on: Bool) async {
        if on { await turnOn(item) } else { await turnOff(item) }
    }

    public func requestAlways(_ item: SenseItem) async {
        update(item) { $0.askedAlways = true }
        always[item] = await service.requestAlways(item)
    }

    public func alwaysNeedsSettings(_ item: SenseItem) -> Bool {
        always[item] == true || switchStates[item]?.askedAlways == true
    }

    public func reloadAlways() {
        for item in items { always[item] = service.alwaysAllowed(item) }
    }

    public func setRetention(_ item: SenseItem, days: Int) async {
        guard let key = item.retentionKey, let status else { return }
        do {
            try await service.setRetention(key: key, days: days, revision: status.revision, reason: L.text("detail.retentionReason"))
            await reloadStatus()
        } catch SensesGatewayError.confirmationCancelled {
        } catch {
            notice = L.text("detail.failed")
        }
    }

    public func deleteAll(_ item: SenseItem) async {
        guard canDelete, working == nil else { return }
        working = item
        defer { working = nil }
        do {
            let result = try await service.deleteRecords(item, reason: L.format("detail.deleteAll", item.name))
            notice = L.format("detail.deleted", result.removed)
            await loadDay(item)
            if item == .location { await places.forget() }
            await reloadStatus()
        } catch SensesGatewayError.confirmationCancelled {
        } catch {
            notice = L.text("detail.failed")
        }
    }

    public func turnOffAndClear(_ item: SenseItem) async {
        guard item.isMirror, working == nil else { return }
        working = item
        defer { working = nil }
        update(item) { $0.on = false }
        await service.stop(item)
        do {
            try await service.clearMirror(item)
            mirrorCounts[item] = 0
        } catch {
            notice = L.text("detail.failed")
        }
    }

    private func update(_ item: SenseItem, _ change: (inout SenseSwitchState) -> Void) {
        do {
            try switches.update(item, change)
        } catch {
            notice = L.text("detail.failed")
        }
        switchStates[item] = switches.state(item)
    }
}
