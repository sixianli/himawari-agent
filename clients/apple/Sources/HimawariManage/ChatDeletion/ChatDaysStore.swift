import Foundation
import HimawariCore
import Observation

@MainActor
@Observable
final class ChatDaysStore {
    struct Month: Identifiable, Equatable {
        let id: String
        let days: [ChatDays.Day]
    }

    enum Phase: Equatable {
        case loading
        case unreachable
        case loaded(ChatDays)
    }

    private(set) var phase: Phase = .loading
    private(set) var picked: Set<String> = []

    @ObservationIgnored let client: ChatDeletionClient
    @ObservationIgnored private let wait: @Sendable () async throws -> Void

    init(client: ChatDeletionClient, wait: @escaping @Sendable () async throws -> Void = { try await Task.sleep(for: .seconds(2)) }) {
        self.client = client
        self.wait = wait
    }

    var days: [ChatDays.Day] {
        if case .loaded(let list) = phase { return list.days }
        return []
    }

    var months: [Month] {
        Dictionary(grouping: days) { String($0.date.prefix(7)) }
            .map { Month(id: $0.key, days: $0.value.sorted { $0.date > $1.date }) }
            .sorted { $0.id > $1.id }
    }

    var allPicked: Bool { !days.isEmpty && picked.count == days.count }

    var pick: ChatDayPick? {
        guard case .loaded(let list) = phase else { return nil }
        return ChatDayPick(dates: picked, of: list)
    }

    func load() async {
        while !Task.isCancelled {
            do {
                let list = try await client.days()
                phase = .loaded(list)
                picked.formIntersection(list.days.map(\.date))
                return
            } catch {
                if Task.isCancelled { return }
                if case .loaded = phase { return }
                phase = .unreachable
            }
            guard (try? await wait()) != nil else { return }
        }
    }

    func toggle(_ day: ChatDays.Day) {
        picked.formSymmetricDifference([day.date])
    }

    func toggleAll() {
        picked = allPicked ? [] : Set(days.map(\.date))
    }

    nonisolated static func date(_ text: String) -> Date? {
        let parts = text.split(separator: "-").compactMap { Int($0) }
        guard parts.count >= 2 else { return nil }
        return Calendar.current.date(from: DateComponents(year: parts[0], month: parts[1], day: parts.count > 2 ? parts[2] : 1, hour: 12))
    }
}
