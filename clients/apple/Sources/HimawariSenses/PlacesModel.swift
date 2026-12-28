import Foundation
import HimawariCore
import Observation

public enum PlacesLoad: Equatable {
    case loading
    case loaded(DayPlacesSnapshot)
    case failed
}

public enum PlaceAddress: Equatable {
    case looking
    case found(String)
    case unknown
}

@MainActor
@Observable
public final class PlacesModel {
    public private(set) var today: PlacesLoad = .loading
    public private(set) var past: [String: PlacesLoad] = [:]
    public private(set) var pastDays: [PlaceDay] = []
    public private(set) var pastDaysLoad: PerceptionDeletionLoad = .loading
    public private(set) var nextBefore: String?
    public private(set) var timeZones: [String: String] = [:]
    public private(set) var addresses: [String: PlaceAddress] = [:]
    public private(set) var working = false

    @ObservationIgnored private let service: SensesService

    init(service: SensesService) {
        self.service = service
    }

    public var canRead: Bool { service.operations.contains(SenseOperation.readPlaces) }
    public var canReadPastDays: Bool { service.operations.contains(SenseOperation.readPlaceDays) }
    public var canName: Bool { service.operations.contains(SenseOperation.namePlace) }
    public var canDelete: Bool { service.operations.contains(SenseOperation.deleteRecords) }

    public func load(_ day: String?) -> PlacesLoad {
        guard let day else { return today }
        return past[day] ?? .loading
    }

    @discardableResult
    public func reload(_ day: String?) async -> Bool {
        guard canRead else { return true }
        if load(day) == .failed { keep(day, .loading) }
        do {
            let snapshot = try await service.places(day: day)
            keep(day, .loaded(snapshot))
            await findTimeZones(snapshot.places)
            return true
        } catch {
            if case .loaded = load(day) { return false }
            keep(day, .failed)
            return false
        }
    }

    public func keepLoaded(_ day: String?, wait: (TimeInterval) async throws -> Void = { try await Task.sleep(for: .seconds($0)) }) async {
        await ReadRetry.keepTrying(wait: wait) { await reload(day) }
    }

    private func keep(_ day: String?, _ load: PlacesLoad) {
        if let day { past[day] = load } else { today = load }
    }

    private func findTimeZones(_ places: [DayPlace]) async {
        for place in places where place.timeZone == nil && timeZones[place.id] == nil {
            timeZones[place.id] = await service.look(at: place.spot)?.timeZone
        }
    }

    public func loadPastDays() async {
        if pastDaysLoad == .failed { pastDaysLoad = .loading }
        do {
            let page = try await service.placeDays(before: nil)
            pastDays = page.days
            nextBefore = page.nextBefore
            pastDaysLoad = .loaded
        } catch {
            if pastDaysLoad != .loaded { pastDaysLoad = .failed }
        }
    }

    public func loadMorePastDays(wait: (TimeInterval) async throws -> Void = { try await Task.sleep(for: .seconds($0)) }) async {
        guard let before = nextBefore else { return }
        await ReadRetry.keepTrying(wait: wait) {
            guard nextBefore == before else { return true }
            guard let page = try? await service.placeDays(before: before) else { return false }
            guard nextBefore == before else { return true }
            pastDays += page.days
            nextBefore = page.nextBefore
            return true
        }
    }

    public func address(of place: DayPlace) -> PlaceAddress {
        addresses[place.id] ?? .looking
    }

    public func findAddress(_ place: DayPlace) async {
        if case .found = addresses[place.id] { return }
        addresses[place.id] = .looking
        let found = await service.look(at: place.spot)
        if let zone = found?.timeZone, place.timeZone == nil { timeZones[place.id] = zone }
        addresses[place.id] = found?.address.map(PlaceAddress.found) ?? .unknown
    }

    public func name(_ place: DayPlace, _ typed: String, on day: String?) async throws {
        let name = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        try await change(day) {
            try await service.namePlace(place.recordIds, name: name.isEmpty ? nil : name)
        }
    }

    public func delete(_ place: DayPlace, on day: String?) async throws {
        try await change(day) {
            _ = try await service.delete(.records(place.recordIds), reason: L.text("places.deleteOne"))
        }
    }

    private func change(_ day: String?, _ send: () async throws -> Void) async throws {
        working = true
        defer { working = false }
        try await send()
        past = past.filter { $0.key == day }
        await reload(day)
        if day != nil {
            await reload(nil)
            await loadPastDays()
        }
    }

    func forget() async {
        past = [:]
        pastDays = []
        nextBefore = nil
        await reload(nil)
        await loadPastDays()
    }
}
