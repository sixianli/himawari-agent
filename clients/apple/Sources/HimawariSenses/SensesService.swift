import Foundation
import HimawariCore
#if canImport(HealthKit)
import HimawariHealth
#endif
#if os(iOS)
import HimawariPhotos
#endif

public enum SenseOperation {
    public static let deleteRecords = "perception.records.delete"
    public static let readPlaces = "perception.places.read"
    public static let readPlaceDays = "perception.place_days.read"
    public static let namePlace = "perception.place.name"
}

@MainActor
public protocol SensesService: AnyObject {
    var server: SenseServerView? { get }
    var deviceId: String? { get }
    var operations: Set<String> { get }
    func configuredRetention(_ key: String) -> Int?
    func authorization(_ item: SenseItem) async -> SenseAuthorization
    func requestAuthorization(_ item: SenseItem) async -> SenseAuthorization
    func alwaysAllowed(_ item: SenseItem) -> Bool?
    func requestAlways(_ item: SenseItem) async -> Bool
    func start(_ item: SenseItem)
    func stop(_ item: SenseItem) async
    func status() async throws -> PerceptionStatusSnapshot
    func day(_ item: SenseItem) async throws -> PerceptionDaySnapshot
    func health() async throws -> HealthOverviewSnapshot
    func places(day: String?) async throws -> DayPlacesSnapshot
    func placeDays(before: String?) async throws -> PlaceDaysSnapshot
    func namePlace(_ recordIds: [String], name: String?) async throws
    func look(at spot: PlaceSpot) async -> PlaceOnMap?
    func readHealth(skipping skipped: Int, count: Int) async throws -> HealthPhoneReading
    func shareHealth(_ reading: HealthPhoneReading) async
    func switchOffHealth() async
    func photoReading() async -> PhotoReadingStatus?
    func forgetPhotos() async
    var healthFallbackDays: Int? { get }
    func deleteHealthFallback() async throws
    func setSense(_ sense: String, enabled: Bool, revision: Int, reason: String) async throws
    func refreshServer() async
    func setRetention(key: String, days: Int?, revision: Int, reason: String) async throws
    func deleteRecords(_ item: SenseItem, reason: String) async throws -> PerceptionDeletionSnapshot
    func dayPage(_ day: String?, cursor: String?) async throws -> PerceptionDaySnapshot
    func episode(_ episodeId: String, cursor: String?) async throws -> PerceptionEpisodeSnapshot
    func delete(_ target: PerceptionDeletionTarget, reason: String) async throws -> PerceptionDeletionSnapshot
    func mirrorCount(_ item: SenseItem) async -> Int?
    func clearMirror(_ item: SenseItem) async throws
    func retryWaiting() async
}

public struct HealthPhoneReading: Sendable, Equatable {
    public let readAt: Date
    public let days: [HealthDay]
    public let hasEarlier: Bool

    public init(readAt: Date, days: [HealthDay], hasEarlier: Bool) {
        self.readAt = readAt
        self.days = days
        self.hasEarlier = hasEarlier
    }

    static let recentDayCount = 7

    public var recentDays: [HealthDay] { days.dropFirst().prefix(Self.recentDayCount).filter { !$0.entries.isEmpty } }
    public var olderDays: [HealthDay] { days.dropFirst(1 + Self.recentDayCount).filter { !$0.entries.isEmpty } }
    public var hasOlderDays: Bool { hasEarlier || !olderDays.isEmpty }
    public var hasEarlierDays: Bool { hasOlderDays || !recentDays.isEmpty }
}

public enum HealthPhoneProblem: Error, Equatable {
    case locked
    case unreadable
}

public extension SensesService {
    func retryWaiting() async {}
    func photoReading() async -> PhotoReadingStatus? { nil }
    func forgetPhotos() async {}
    func places(day: String?) async throws -> DayPlacesSnapshot { throw SensesGatewayError.notInstalled }
    func placeDays(before: String?) async throws -> PlaceDaysSnapshot { throw SensesGatewayError.notInstalled }
    func namePlace(_ recordIds: [String], name: String?) async throws { throw SensesGatewayError.notInstalled }
    func look(at spot: PlaceSpot) async -> PlaceOnMap? { nil }
}

@MainActor
public protocol AlwaysCollecting: SenseCollector {
    var alwaysAllowed: Bool { get }
    func requestAlways() async -> Bool
}

@MainActor
public final class LiveSensesService: SensesService {
    private let gateway: SensesGateway
    private let sink: SenseSink
    private let healthFallback: HealthFallbackSync
    private let deletions: PerceptionDeletionSync
    private let collectors: [SenseItem: SenseCollector]
    private let configuration: () -> DeviceConfiguration?
    private let refreshConfiguration: () async -> Void
    private var running: Set<SenseItem> = []
    public let deviceId: String?
    public let operations: Set<String>

    public init(
        api: DeviceAPI,
        store: LocalStore,
        deviceId: String?,
        confirmation: ConfirmationSigner?,
        operations: Set<String>,
        configuration: @escaping () -> DeviceConfiguration?,
        refreshConfiguration: @escaping () async -> Void
    ) {
        gateway = SensesGateway(api: api, confirmation: confirmation)
        let queue = PerceptionQueue(store: store, transport: api)
        let problems = ReadProblems(transport: api)
        deletions = PerceptionDeletionSync(store: store, source: api, queue: queue, thisDevice: deviceId)
        healthFallback = HealthFallbackSync(store: store, transport: api)
        sink = SenseSink(
            queue: queue,
            mirror: MirrorSync(store: store, transport: api),
            store: store,
            deletions: deletions,
            problems: problems,
            healthFallback: healthFallback,
            configuration: configuration
        )
        collectors = SenseCollectors.all()
        self.configuration = configuration
        self.refreshConfiguration = refreshConfiguration
        self.deviceId = deviceId
        self.operations = operations
    }

    public var healthFallbackDays: Int? { configuration()?.perception?.healthFallbackDays }

    public var server: SenseServerView? { SenseServerView.from(configuration()) }

    public func configuredRetention(_ key: String) -> Int? {
        configuration()?.perception?.retentionDays?[key]
    }

    public func authorization(_ item: SenseItem) async -> SenseAuthorization {
        await collectors[item]?.authorization() ?? .unavailable
    }

    public func requestAuthorization(_ item: SenseItem) async -> SenseAuthorization {
        await collectors[item]?.requestAuthorization() ?? .unavailable
    }

    public func alwaysAllowed(_ item: SenseItem) -> Bool? {
        (collectors[item] as? AlwaysCollecting)?.alwaysAllowed
    }

    public func requestAlways(_ item: SenseItem) async -> Bool {
        await (collectors[item] as? AlwaysCollecting)?.requestAlways() ?? false
    }

    public func start(_ item: SenseItem) {
        guard let collector = collectors[item], !running.contains(item) else { return }
        running.insert(item)
        collector.start(sink)
    }

    public func stop(_ item: SenseItem) async {
        collectors[item]?.stop()
        running.remove(item)
        await sink.discard(item)
    }

    public func status() async throws -> PerceptionStatusSnapshot {
        try await gateway.status()
    }

    public func day(_ item: SenseItem) async throws -> PerceptionDaySnapshot {
        try await gateway.day(types: item.recordTypes)
    }

    public func health() async throws -> HealthOverviewSnapshot {
        try await gateway.health()
    }

    public func places(day: String?) async throws -> DayPlacesSnapshot {
        try await gateway.places(day: day)
    }

    public func placeDays(before: String?) async throws -> PlaceDaysSnapshot {
        try await gateway.placeDays(before: before)
    }

    public func namePlace(_ recordIds: [String], name: String?) async throws {
        try await gateway.namePlace(recordIds, name: name)
    }

    public func look(at spot: PlaceSpot) async -> PlaceOnMap? {
        await PlaceOnMap.look(at: spot)
    }

    public func readHealth(skipping skipped: Int, count: Int) async throws -> HealthPhoneReading {
        #if canImport(HealthKit)
        do {
            let now = Date()
            let days = try await HealthReader.shared.days(ending: now, count: count, skipping: skipped)
            let earlier: Bool
            if let oldest = days.last, let start = PerceptionTime.noon(oldest.day).map(Calendar.current.startOfDay(for:)) {
                earlier = try await HealthReader.shared.hasAnything(before: start)
            } else {
                earlier = false
            }
            return HealthPhoneReading(readAt: now, days: days, hasEarlier: earlier)
        } catch HealthReadError.locked {
            throw HealthPhoneProblem.locked
        }
        #else
        throw HealthPhoneProblem.unreadable
        #endif
    }

    public func shareHealth(_ reading: HealthPhoneReading) async {
        guard let kept = sink.healthFallbackDays else { return }
        try? await healthFallback.save(Array(reading.days.prefix(kept)), readAt: reading.readAt)
    }

    public func switchOffHealth() async {
        try? await healthFallback.tellSwitchedOff()
    }

    public func photoReading() async -> PhotoReadingStatus? {
        #if os(iOS)
        await PhotoReadingTask.status()
        #else
        nil
        #endif
    }

    public func forgetPhotos() async {
        #if os(iOS)
        PhotoReadingTask.forgetEverything()
        #endif
    }

    public func deleteHealthFallback() async throws {
        try await healthFallback.delete()
    }

    public func setSense(_ sense: String, enabled: Bool, revision: Int, reason: String) async throws {
        try await gateway.setSense(sense, enabled: enabled, expectedRevision: revision, reason: reason)
    }

    public func refreshServer() async {
        await refreshConfiguration()
    }

    public func setRetention(key: String, days: Int?, revision: Int, reason: String) async throws {
        try await gateway.setRetention(key: key, days: days, expectedRevision: revision, reason: reason)
    }

    public func deleteRecords(_ item: SenseItem, reason: String) async throws -> PerceptionDeletionSnapshot {
        try await delete(.types(item.recordTypes, deviceId: deviceId), reason: reason)
    }

    public func dayPage(_ day: String?, cursor: String?) async throws -> PerceptionDaySnapshot {
        try await gateway.day(day, cursor: cursor)
    }

    public func episode(_ episodeId: String, cursor: String?) async throws -> PerceptionEpisodeSnapshot {
        try await gateway.episode(episodeId, cursor: cursor)
    }

    public func delete(_ target: PerceptionDeletionTarget, reason: String) async throws -> PerceptionDeletionSnapshot {
        let result = try await gateway.delete(target, reason: reason)
        await deletions.sync()
        return result
    }

    public func mirrorCount(_ item: SenseItem) async -> Int? {
        guard let kind = item.mirrorKind else { return nil }
        return await sink.mirrorCount(kind: kind)
    }

    public func clearMirror(_ item: SenseItem) async throws {
        guard let kind = item.mirrorKind else { return }
        try await sink.clearMirror(kind: kind)
    }

    public func flush() async {
        await sink.flush()
    }

    public func retryWaiting() async {
        await sink.retryWaiting()
        await switchOffHealth()
    }
}

@MainActor
enum SenseCollectors {
    static func all() -> [SenseItem: SenseCollector] {
        #if os(iOS)
        let list: [SenseCollector] = [
            LocationCollector(),
            CalendarCollector(),
            HealthCollector(),
            ContactsCollector(),
            PhotosCollector(),
            ClipboardCollector(),
        ]
        return Dictionary(uniqueKeysWithValues: list.map { ($0.item, $0) })
        #else
        return [:]
        #endif
    }
}
