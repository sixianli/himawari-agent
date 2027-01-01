import Foundation
import HimawariCore
import Observation

@MainActor
@Observable
final class AccountDeletionStore {
    struct Dates: Equatable {
        let eraseAt: Date
        let lockedBackupsGoneAt: Date?
    }

    enum Phase: Equatable {
        case loading
        case unreachable
        case ready(Dates)
    }

    private(set) var phase: Phase = .loading
    private(set) var working = false
    var failed = false

    @ObservationIgnored private let closer: any AccountCloser

    @ObservationIgnored private let wait: @Sendable () async throws -> Void

    init(closer: any AccountCloser, wait: @escaping @Sendable () async throws -> Void = { try await Task.sleep(for: .seconds(2)) }) {
        self.closer = closer
        self.wait = wait
    }

    func load() async {
        while !Task.isCancelled {
            if await read() { return }
            guard (try? await wait()) != nil else { return }
        }
    }

    func reload() async {
        phase = .loading
        _ = await read()
    }

    private func read() async -> Bool {
        do {
            let plan = try await closer.plan()
            let goneAt = plan.lockedBackupsGoneAt.flatMap(Timestamp.parse)
            guard let eraseAt = Timestamp.parse(plan.eraseAt), (goneAt == nil) == (plan.lockedBackupsGoneAt == nil) else { throw DeviceAPIError.invalidResponse }
            phase = .ready(Dates(eraseAt: eraseAt, lockedBackupsGoneAt: goneAt))
            return true
        } catch {
            if case .ready = phase { return true }
            if !Task.isCancelled { phase = .unreachable }
            return false
        }
    }

    func close(reason: String) async -> String? {
        guard !working else { return nil }
        working = true
        defer { working = false }
        do {
            return try await closer.close(reason: reason)
        } catch {
            failed = ManageGateway.wasAsked(error)
            return nil
        }
    }
}
