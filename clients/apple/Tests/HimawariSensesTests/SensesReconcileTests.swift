import Foundation
import HimawariCore
import Testing
@testable import HimawariSenses

@MainActor
final class RecordingSensesService: SensesService {
    var server: SenseServerView?
    var serverAfterRefresh: SenseServerView?
    var authorizationValue: SenseAuthorization = .allowed
    var deviceId: String? { nil }
    var operations: Set<String> { [] }
    private(set) var started: [SenseItem] = []
    private(set) var stopped: [SenseItem] = []

    func configuredRetention(_ key: String) -> Int? { nil }
    func authorization(_ item: SenseItem) async -> SenseAuthorization { authorizationValue }
    private(set) var requested: [SenseItem] = []
    var grantedOnRequest: SenseAuthorization?
    func requestAuthorization(_ item: SenseItem) async -> SenseAuthorization {
        requested.append(item)
        if let grantedOnRequest { authorizationValue = grantedOnRequest }
        return authorizationValue
    }
    func alwaysAllowed(_ item: SenseItem) -> Bool? { nil }
    func requestAlways(_ item: SenseItem) async -> Bool { false }
    func start(_ item: SenseItem) { started.append(item) }
    func stop(_ item: SenseItem) async { stopped.append(item) }
    func status() async throws -> PerceptionStatusSnapshot {
        let json = "{\"state\":\"active\",\"pausedUntil\":null,\"senses\":[],\"day\":\"2026-11-14\",\"todayCount\":0,\"availableSenses\":[],\"retention\":[],\"revision\":1}"
        return try JSONDecoder().decode(PerceptionStatusSnapshot.self, from: Data(json.utf8))
    }
    var dayFailuresLeft = Int.max
    private(set) var dayCalls = 0
    func day(_ item: SenseItem) async throws -> PerceptionDaySnapshot {
        dayCalls += 1
        if dayFailuresLeft > 0 {
            dayFailuresLeft -= 1
            throw URLError(.badServerResponse)
        }
        let json = "{\"day\":\"2026-11-29\",\"total\":0,\"rows\":[],\"nextCursor\":null}"
        return try JSONDecoder().decode(PerceptionDaySnapshot.self, from: Data(json.utf8))
    }
    private(set) var photosForgotten = 0
    func forgetPhotos() async { photosForgotten += 1 }
    func setSense(_ sense: String, enabled: Bool, revision: Int, reason: String) async throws {}
    func refreshServer() async { server = serverAfterRefresh }
    func setRetention(key: String, days: Int?, revision: Int, reason: String) async throws {}
    func deleteRecords(_ item: SenseItem, reason: String) async throws -> PerceptionDeletionSnapshot { throw SensesGatewayError.notInstalled }
    private(set) var healthReads: [[Int]] = []
    var healthReading: HealthPhoneReading?
    var healthProblem: HealthPhoneProblem?
    private(set) var shared: [HealthPhoneReading] = []
    private(set) var toldHealthOff = 0
    private(set) var healthCopyDeleted = 0
    var healthFallbackDays: Int? { 30 }
    func health() async throws -> HealthOverviewSnapshot {
        HealthOverviewSnapshot(fallback: HealthFallbackView(switchedOn: toldHealthOff == 0, asOf: nil, keptDays: 30), uses: [])
    }
    func readHealth(skipping skipped: Int, count: Int) async throws -> HealthPhoneReading {
        healthReads.append([skipped, count])
        if let healthProblem { throw healthProblem }
        let days = (skipped ..< skipped + count).map { HealthDay(day: PerceptionTime.shift(day: "2026-12-22", by: -$0) ?? "", entries: []) }
        return healthReading ?? HealthPhoneReading(readAt: Date(timeIntervalSince1970: Double(healthReads.count)), days: days, hasEarlier: skipped + count < 50)
    }
    func shareHealth(_ reading: HealthPhoneReading) async { shared.append(reading) }
    func switchOffHealth() async { toldHealthOff += 1 }
    func deleteHealthFallback() async throws { healthCopyDeleted += 1 }
    func dayPage(_ day: String?, cursor: String?) async throws -> PerceptionDaySnapshot { throw SensesGatewayError.notInstalled }
    func episode(_ episodeId: String, cursor: String?) async throws -> PerceptionEpisodeSnapshot { throw SensesGatewayError.notInstalled }
    func delete(_ target: PerceptionDeletionTarget, reason: String) async throws -> PerceptionDeletionSnapshot { throw SensesGatewayError.notInstalled }
    var mirrorCounts: [SenseItem: Int] = [:]
    func mirrorCount(_ item: SenseItem) async -> Int? { mirrorCounts[item] }
    func clearMirror(_ item: SenseItem) async throws {}
}

@MainActor
struct SensesReconcileTests {
    static let allowingServer = SenseServerView(
        state: "active",
        enabledSenses: Set(SenseItem.allCases.compactMap(\.serverSense)),
        knownTypes: nil
    )

    private func makeModel(on item: SenseItem, service: RecordingSensesService) throws -> SensesModel {
        service.server = Self.allowingServer
        let store = MemoryLocalStore()
        try SenseSwitches(store: store).update(item) { $0.on = true }
        return SensesModel(service: service, store: store)
    }

    @Test func refreshStopsAnItemWhoseSystemAccessWasTakenAway() async throws {
        let service = RecordingSensesService()
        let model = try makeModel(on: .clipboard, service: service)
        await model.refresh()
        #expect(service.started.contains(.clipboard))
        #expect(!service.stopped.contains(.clipboard))
        service.authorizationValue = .denied
        await model.refresh()
        #expect(service.stopped.contains(.clipboard))
    }

    @Test func refreshAsksAgainWhenASwitchedOnItemNowNeedsMoreSystemAccess() async throws {
        let service = RecordingSensesService()
        let model = try makeModel(on: .health, service: service)
        service.authorizationValue = .notAsked
        service.grantedOnRequest = .allowed
        await model.refresh()
        #expect(service.requested == [.health])
        #expect(service.started == [.health])
    }

    @Test func refreshNeverAsksForSystemAccessForAnItemThatIsSwitchedOff() async throws {
        let service = RecordingSensesService()
        let model = try makeModel(on: .clipboard, service: service)
        service.authorizationValue = .notAsked
        await model.refresh()
        #expect(service.requested == [.clipboard])
        #expect(!service.requested.contains(.health))
    }

    @Test func refreshNeverStartsAnItemThatIsSwitchedOff() async throws {
        let service = RecordingSensesService()
        let model = try makeModel(on: .clipboard, service: service)
        await model.refresh()
        #expect(service.started == [.clipboard])
        #expect(service.stopped.contains(.location))
    }

    @Test func turnOnStartsTheCollectorOnceTheServerNowAllowsTheSense() async throws {
        let service = RecordingSensesService()
        service.server = SenseServerView(state: "active", enabledSenses: [], knownTypes: nil)
        service.serverAfterRefresh = Self.allowingServer
        let model = SensesModel(service: service, store: MemoryLocalStore())
        await model.turnOn(.clipboard)
        #expect(service.started == [.clipboard])
        #expect(!service.stopped.contains(.clipboard))
    }

    @Test func turnOnDoesNotStartTheCollectorWhenTheServerStillRefuses() async throws {
        let service = RecordingSensesService()
        service.server = SenseServerView(state: "active", enabledSenses: [], knownTypes: nil)
        service.serverAfterRefresh = service.server
        let model = SensesModel(service: service, store: MemoryLocalStore())
        await model.turnOn(.clipboard)
        #expect(service.started.isEmpty)
    }

    @Test func refreshDoesNotStartACollectorBeforeTheServerConfigurationIsKnown() async throws {
        let service = RecordingSensesService()
        let store = MemoryLocalStore()
        try SenseSwitches(store: store).update(.clipboard) { $0.on = true }
        let model = SensesModel(service: service, store: store)
        await model.refresh()
        #expect(service.started.isEmpty)
    }

    @Test func theServerCopyCanBeRemovedOnlyWhileTheMirrorIsOffAndHoldsData() async throws {
        let service = RecordingSensesService()
        service.mirrorCounts = [.calendar: 4, .contacts: 0]
        let model = try makeModel(on: .contacts, service: service)
        await model.refresh()
        #expect(model.serverCopyRemovable(.calendar))
        #expect(!model.serverCopyRemovable(.contacts))
        #expect(!model.serverCopyRemovable(.location))
        await model.turnOn(.calendar)
        #expect(!model.serverCopyRemovable(.calendar))
    }
}

@MainActor
struct SenseTurnOnFeedbackTests {
    @Test func turningOnThatDoesNotEndOnSaysWhy() async {
        let service = RecordingSensesService()
        service.server = SenseServerView(state: "active", enabledSenses: [], knownTypes: ["clipboard.item"])
        service.serverAfterRefresh = service.server
        let model = SensesModel(service: service, store: MemoryLocalStore())
        await model.turnOn(.location)
        #expect(model.state(.location) == .serverUnsupported)
        #expect(model.notice != nil)
    }

    @Test func turningPhotosOffForgetsWhatThePhoneReadInThem() async {
        let service = RecordingSensesService()
        service.server = SensesReconcileTests.allowingServer
        let model = SensesModel(service: service, store: MemoryLocalStore())
        await model.turnOn(.photos)
        #expect(service.photosForgotten == 0)
        await model.turnOff(.calendar)
        #expect(service.photosForgotten == 0)
        await model.turnOff(.photos)
        #expect(service.photosForgotten == 1)
        #expect(service.stopped.contains(.photos))
    }

    @Test func turningOnThatWorksSaysNothing() async {
        let service = RecordingSensesService()
        service.server = SensesReconcileTests.allowingServer
        let model = SensesModel(service: service, store: MemoryLocalStore())
        await model.turnOn(.calendar)
        #expect(model.state(.calendar) == .on)
        #expect(model.notice == nil)
    }

    @Test func turningOnWhenTheSystemShowsNoPromptTellsTheOwner() async {
        let service = RecordingSensesService()
        service.authorizationValue = .notAsked
        service.server = SensesReconcileTests.allowingServer
        let model = SensesModel(service: service, store: MemoryLocalStore())
        await model.turnOn(.calendar)
        #expect(model.state(.calendar) == .off)
        #expect(model.notice != nil)
    }

    @Test func turningOnTellsTheDeviceActionsWhenTheAuthorizationChanged() async {
        let service = RecordingSensesService()
        service.authorizationValue = .allowed
        service.server = SensesReconcileTests.allowingServer
        let model = SensesModel(service: service, store: MemoryLocalStore())
        var changes = 0
        model.authorizationChanged = { changes += 1 }
        await model.turnOn(.calendar)
        #expect(changes == 1)
        await model.turnOn(.calendar)
        #expect(changes == 1)
    }

    @Test func turningOnAsksTheSystemAgainWhenAccessIsOnlyWriteOrDenied() async {
        let service = RecordingSensesService()
        service.authorizationValue = .denied
        service.server = SensesReconcileTests.allowingServer
        let model = SensesModel(service: service, store: MemoryLocalStore())
        await model.turnOn(.calendar)
        #expect(service.requested.contains(.calendar))
        #expect(model.screen(.calendar) == .denied)
    }

    @Test func everyStateThatIsNotOnHasAReason() {
        #expect(SensesModel.notOnReason(.on) == nil)
        #expect(SensesModel.notOnReason(.serverPaused) == nil)
        #expect(SensesModel.notOnReason(.off) != nil)
        #expect(SensesModel.notOnReason(.systemDenied) != nil)
        #expect(SensesModel.notOnReason(.serverUnsupported) != nil)
    }
}

@MainActor
struct SenseDayRetryTests {
    @Test func aFailedDayLoadRetriesUntilTheServerAnswers() async {
        let service = RecordingSensesService()
        service.server = SensesReconcileTests.allowingServer
        service.dayFailuresLeft = 3
        let model = SensesModel(service: service, store: MemoryLocalStore())
        var waits: [TimeInterval] = []
        await model.keepDayLoaded(.health) { waits.append($0) }
        #expect(service.dayCalls == 4)
        #expect(waits == [2, 4, 8])
        guard case .loaded = model.days[.health] else {
            Issue.record("day should be loaded once the server answers")
            return
        }
    }

    @Test func retryingStopsWhenThePageGoesAway() async {
        let service = RecordingSensesService()
        service.server = SensesReconcileTests.allowingServer
        let model = SensesModel(service: service, store: MemoryLocalStore())
        await model.keepDayLoaded(.health) { _ in throw CancellationError() }
        #expect(service.dayCalls == 1)
        #expect(model.days[.health] == .failed)
    }

    @Test func aFailedReloadKeepsTheRecordsAlreadyShown() async {
        let service = RecordingSensesService()
        service.server = SensesReconcileTests.allowingServer
        service.dayFailuresLeft = 0
        let model = SensesModel(service: service, store: MemoryLocalStore())
        #expect(await model.loadDay(.health))
        service.dayFailuresLeft = 1
        #expect(await model.loadDay(.health) == false)
        guard case .loaded = model.days[.health] else {
            Issue.record("records already shown should stay")
            return
        }
    }

    @Test func turningOnDoesNotWaitForTheDayList() async {
        let service = RecordingSensesService()
        service.server = SensesReconcileTests.allowingServer
        let model = SensesModel(service: service, store: MemoryLocalStore())
        await model.turnOn(.health)
        #expect(model.state(.health) == .on)
        #expect(service.dayCalls == 0)
    }

    @Test func theOnScreenRetryWaitGrowsAndIsCapped() {
        #expect(ReadRetry.onScreenDelay(afterFailures: 0) == 0)
        #expect(ReadRetry.onScreenDelay(afterFailures: 1) == 2)
        #expect(ReadRetry.onScreenDelay(afterFailures: 4) == 16)
        #expect(ReadRetry.onScreenDelay(afterFailures: 5) == 30)
        #expect(ReadRetry.onScreenDelay(afterFailures: 40) == 30)
    }
}
