import Foundation
import HimawariCore
import Observation

@MainActor
@Observable
public final class DoneActionsStore {
    public enum Phase: Equatable {
        case loading
        case loaded
        case unsupported
        case failed
    }

    public enum Change: String, Sendable {
        case undo
        case withdraw
        case tryUndo = "try_undo"
    }

    public enum Kind: String, Sendable {
        case payments
    }

    public struct Page: Sendable {
        let threadId: String?
        let before: DoneAction?
    }

    public private(set) var phase: Phase = .loading
    public private(set) var entries: [DoneAction] = []
    public private(set) var more = false
    public private(set) var holdSeconds = 0
    public private(set) var holdChoices: [Int] = []
    public private(set) var working: Set<String> = []
    public private(set) var tried: Set<String> = []
    public private(set) var savingHold = false
    public var failedChange = false

    @ObservationIgnored private var loadingOnce = false
    @ObservationIgnored private let read: (Page) async throws -> DoneActionsSnapshot
    @ObservationIgnored private let send: ([String], Change) async throws -> Void
    @ObservationIgnored private let hold: (Int) async throws -> Void

    public init(gateway: ManageGateway, only: Kind? = nil) {
        read = { page in
            var before: JSONValue = .null
            if let entry = page.before {
                before = [
                    "createdAt": .string(entry.cursor),
                    "entryId": .string(entry.entryId),
                ]
            }
            var payload: [String: JSONValue] = [
                "threadId": page.threadId.map { .string($0) } ?? .null,
                "before": before,
            ]
            if let only { payload["only"] = .string(only.rawValue) }
            return try await gateway.read(.v2, "actions.read", payload: .object(payload), decode: DoneActionsSnapshot.decode)
        }
        send = { ids, change in
            _ = try await gateway.command(
                .v2,
                "actions.change",
                payload: ["entryIds": .array(ids.map { .string($0) }), "action": .string(change.rawValue)],
                options: ManageCommandOptions(confirmReason: M.doneActionsReason(change, ids.count))
            )
        }
        hold = { seconds in
            _ = try await gateway.command(
                .v2,
                "actions.hold.set",
                payload: ["seconds": .number(Double(seconds))],
                options: ManageCommandOptions(confirmReason: M.doneActionsHoldReason(seconds))
            )
        }
    }

    init(snapshot: DoneActionsSnapshot?, failing: Bool = false, after: (@Sendable ([String], Change) -> DoneActionsSnapshot)? = nil) {
        let backend = DoneActionsDemoBackend(snapshot: snapshot)
        read = { _ in
            guard let current = backend.snapshot else { throw ManageGatewayError.unknownType(.v2, "actions.read") }
            return current
        }
        send = { ids, change in
            if failing { throw ManageGatewayError.rejected(status: 409, code: nil) }
            if let after { backend.snapshot = after(ids, change) }
        }
        hold = { seconds in
            if failing { throw ManageGatewayError.rejected(status: 409, code: nil) }
            if let current = backend.snapshot {
                backend.snapshot = DoneActionsSnapshot(entries: current.entries, more: current.more, holdSeconds: seconds, holdChoices: current.holdChoices, generatedAt: current.generatedAt)
            }
        }
        if let snapshot {
            apply(snapshot)
            phase = .loaded
        } else {
            phase = .unsupported
        }
    }

    public func groups(now: Date) -> [DoneActionGroup] { DoneActionList.groups(entries, now: now) }

    public func entry(_ id: String) -> DoneAction? { entries.first { $0.entryId == id } }

    public func laterChange(than entry: DoneAction) -> DoneAction? { entry.laterChange(in: entries) }

    public func loadOnce() async {
        guard phase == .loading, !loadingOnce else { return }
        loadingOnce = true
        defer { loadingOnce = false }
        await load()
    }

    public func load() async {
        do {
            apply(try await readAsFarAs(entries.last))
            phase = .loaded
        } catch let error as ManageGatewayError where TimersStore.isUnsupported(error) {
            phase = .unsupported
        } catch {
            if phase != .loaded { phase = .failed }
        }
    }

    private func readAsFarAs(_ oldest: DoneAction?) async throws -> DoneActionsSnapshot {
        var snapshot = try await read(Page(threadId: nil, before: nil))
        while let oldest, snapshot.more, let last = snapshot.entries.last,
              last.createdAt >= oldest.createdAt, last.entryId != oldest.entryId {
            let next = snapshot.followed(by: try await read(Page(threadId: nil, before: last)))
            guard next.entries.count > snapshot.entries.count else { break }
            snapshot = next
        }
        return snapshot
    }

    public func loadMore() async {
        guard more, let last = entries.last else { return }
        guard let page = try? await read(Page(threadId: nil, before: last)) else { return }
        let known = Set(entries.map(\.entryId))
        entries += page.entries.filter { !known.contains($0.entryId) }
        more = page.more
    }

    public func change(_ entry: DoneAction, _ change: Change) async {
        guard !working.contains(entry.entryId) else { return }
        working.insert(entry.entryId)
        defer { working.remove(entry.entryId) }
        do {
            try await send([entry.entryId], change)
        } catch {
            failedChange = true
            return
        }
        if change == .tryUndo { tried.insert(entry.entryId) }
        await load()
    }

    public func batch(_ runId: String) -> DoneActionBatch? {
        let kept = entries.filter { $0.runId == runId && $0.memoryChange != nil }.sorted { $0.createdAt > $1.createdAt }
        return kept.isEmpty ? nil : DoneActionBatch(runId: runId, entries: kept)
    }

    public func undoAll(_ batch: DoneActionBatch) async {
        let ids = batch.undoable.map(\.entryId).filter { !working.contains($0) }
        guard !ids.isEmpty else { return }
        working.formUnion(ids)
        defer { working.subtract(ids) }
        do {
            try await send(ids, .undo)
        } catch {
            failedChange = true
            return
        }
        await load()
    }

    public func setHold(_ seconds: Int) async {
        guard seconds != holdSeconds, holdChoices.contains(seconds), !savingHold else { return }
        let before = holdSeconds
        holdSeconds = seconds
        savingHold = true
        defer { savingHold = false }
        do {
            try await hold(seconds)
        } catch {
            holdSeconds = before
            failedChange = true
        }
    }

    private func apply(_ snapshot: DoneActionsSnapshot) {
        entries = snapshot.entries
        more = snapshot.more
        holdSeconds = snapshot.holdSeconds
        holdChoices = snapshot.holdChoices
    }
}

final class DoneActionsDemoBackend: @unchecked Sendable {
    var snapshot: DoneActionsSnapshot?

    init(snapshot: DoneActionsSnapshot?) {
        self.snapshot = snapshot
    }
}

extension DoneAction {
    var structuredPreview: String? {
        preview.flatMap { JSONReading.of($0) == nil ? nil : $0 }
    }
}
