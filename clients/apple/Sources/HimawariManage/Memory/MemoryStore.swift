import Foundation
import HimawariCore
import Observation

@MainActor
@Observable
public final class MemoryStore {
    public enum Phase: Equatable {
        case loading
        case loaded
        case failed(String?)
    }

    public private(set) var phase: Phase = .loading
    public private(set) var overview: MemoryOverview?
    public private(set) var allowances: [OwnerAllowance] = []
    public private(set) var allowanceDays: Int?

    @ObservationIgnored private let gateway: ManageGateway
    @ObservationIgnored private var unsaved: [String: (original: String, edited: String)] = [:]

    public init(gateway: ManageGateway) {
        self.gateway = gateway
    }

    public func load() async {
        do {
            async let overviewRead = gateway.snapshot(.v2, "memory.overview.read", as: MemoryOverview.self)
            async let allowancesRead = gateway.snapshot(.v2, "memory.rules.read", as: AllowanceBook.self)
            overview = try await overviewRead
            let book = try await allowancesRead
            allowances = book.allowances ?? []
            allowanceDays = book.allowanceDays
            phase = .loaded
        } catch let ManageGatewayError.rejected(_, code, _) {
            refreshFailed(code)
        } catch {
            refreshFailed(nil)
        }
    }

    private func refreshFailed(_ code: String?) {
        if phase != .loaded { phase = .failed(code) }
    }

    public func search(_ query: String) async throws -> [MemorySearchHit] {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return [] }
        return try await gateway.snapshot(.v2, "memory.search.read", payload: ["query": .string(trimmed)], as: MemorySearchSnapshot.self).results
    }

    public func memory(_ id: String) -> MemoryItem? {
        overview?.memories.first { $0.memoryId == id && $0.status == "active" }
    }

    public func groups(categoryLabel: (String) -> String) -> [MemoryGroup] {
        MemoryOrganizer.groups(overview?.memories ?? [], categoryLabel: categoryLabel)
    }

    public var topics: [MemoryTopic] {
        MemoryOrganizer.topics(overview?.memories ?? [])
    }

    public func topic(_ category: String) -> MemoryTopic? {
        topics.first { $0.category == category }
    }

    public func provenance(_ item: MemoryItem) -> MemoryProvenance {
        MemoryOrganizer.provenance(item, imports: overview?.imports ?? [])
    }

    public func unsavedText(of item: MemoryItem) -> String? {
        guard let kept = unsaved[item.memoryId], kept.original == item.text else { return nil }
        return kept.edited
    }

    public func keepUnsaved(_ edited: String, of item: MemoryItem) {
        unsaved[item.memoryId] = edited == item.text ? nil : (item.text, edited)
    }

    public func forgetUnsaved(_ item: MemoryItem) {
        unsaved[item.memoryId] = nil
    }

    public func correct(_ item: MemoryItem, text: String, reason: String) async throws {
        let contentRef = try await gateway.uploadText(text, dataClassification: item.dataClassification ?? "private")
        _ = try await gateway.command(
            .v2,
            "memory.mutate",
            payload: [
                "action": "correct",
                "memoryId": .string(item.memoryId),
                "expectedRevision": .number(Double(item.revision)),
                "contentRef": .string(contentRef),
                "historyId": nil,
            ],
            options: ManageCommandOptions(confirmReason: reason)
        )
        await load()
    }

    public var recentBatches: [MemoryChangeBatch] {
        (overview?.changeBatches ?? []).filter { !$0.undone }.sorted { $0.finishedAt > $1.finishedAt }
    }

    public func changeBatch(_ id: String) -> MemoryChangeBatch? {
        overview?.changeBatches?.first { $0.batchId == id }
    }

    public func undoBatch(_ batch: MemoryChangeBatch, reason: String) async throws -> Int {
        try await undo("memory.batch.undo", batchId: batch.batchId, reason: reason)
        return changeBatch(batch.batchId)?.keptAfterUndo ?? 0
    }

    public var recentRechecks: [MemorySourceRecheck] {
        (overview?.sourceRechecks ?? []).filter { !$0.undone }.sorted { $0.finishedAt > $1.finishedAt }
    }

    public func recheck(_ id: String) -> MemorySourceRecheck? {
        overview?.sourceRechecks?.first { $0.batchId == id }
    }

    public func undoRecheck(_ recheck: MemorySourceRecheck, reason: String) async throws {
        try await undo("memory.batch.undo", batchId: recheck.batchId, reason: reason)
    }

    public func fileBatch(_ id: String) -> MemoryImport? {
        overview?.imports.first { $0.batchId == id }
    }

    public func fileBatch(of item: MemoryItem) -> MemoryImport? {
        MemoryOrganizer.batch(of: item, in: overview?.imports ?? []).flatMap { $0.fileName == nil ? nil : $0 }
    }

    public func memories(in batch: MemoryImport) -> [MemoryItem] {
        (overview?.memories ?? []).filter { $0.importBatchId == batch.batchId && $0.status == "active" }
    }

    public func undoFileBatch(_ batch: MemoryImport, reason: String) async throws {
        try await undo("memory.import.undo", batchId: batch.batchId, reason: reason)
    }

    private func undo(_ command: String, batchId: String, reason: String) async throws {
        _ = try await gateway.command(
            .v2,
            command,
            payload: ["batchId": .string(batchId)],
            options: ManageCommandOptions(confirmReason: reason)
        )
        await load()
    }

    public var trashed: [MemoryItem] {
        (overview?.memories ?? []).filter { $0.status == "trashed" }
    }

    public static func previousVersions(of item: MemoryItem) -> [MemoryItem.History] {
        guard item.status == "active" else { return [] }
        var seen: Set<String> = [item.text]
        return item.history
            .filter { $0.kind != "reaffirmed" }
            .sorted { $0.at > $1.at }
            .filter { seen.insert($0.text).inserted }
    }

    public static func trashDeadline(of item: MemoryItem) -> Date? {
        guard let trashedAt = Timestamp.parse(item.updatedAt ?? item.recordedAt) else { return nil }
        return trashedAt.addingTimeInterval(TimeInterval(ClientCapabilities.memoryTrashDays) * 86_400)
    }

    public func restoreVersion(_ item: MemoryItem, historyId: Int, reason: String) async throws {
        try await mutate(item, action: "restore_version", historyId: historyId, reason: reason)
    }

    public func recover(_ item: MemoryItem, reason: String) async throws {
        try await mutate(item, action: "recover", historyId: nil, reason: reason)
    }

    private func mutate(_ item: MemoryItem, action: String, historyId: Int?, reason: String) async throws {
        _ = try await gateway.command(
            .v2,
            "memory.mutate",
            payload: [
                "action": .string(action),
                "memoryId": .string(item.memoryId),
                "expectedRevision": .number(Double(item.revision)),
                "contentRef": nil,
                "historyId": historyId.map { JSONValue.number(Double($0)) } ?? .null,
            ],
            options: ManageCommandOptions(confirmReason: reason)
        )
        await load()
    }

    public func delete(_ item: MemoryItem, reason: String) async throws {
        _ = try await gateway.command(
            .v2,
            "memory.mutate",
            payload: [
                "action": "delete",
                "memoryId": .string(item.memoryId),
                "expectedRevision": .number(Double(item.revision)),
                "contentRef": nil,
                "historyId": nil,
            ],
            options: ManageCommandOptions(confirmReason: reason)
        )
        await load()
    }

    public var allowanceGroups: [AllowanceGroup] {
        OwnerAllowance.Term.allCases.compactMap { term in
            let kept = allowances.filter { $0.term == term }
            return kept.isEmpty ? nil : AllowanceGroup(term: term, allowances: kept)
        }
    }

    public func revoke(_ allowance: OwnerAllowance, reason: String) async throws {
        guard let index = allowances.firstIndex(of: allowance) else { return }
        allowances.remove(at: index)
        do {
            _ = try await gateway.command(
                .v2,
                "approval.allowance.revoke",
                payload: ["allowanceId": .string(allowance.allowanceId)],
                options: ManageCommandOptions(confirmReason: reason)
            )
        } catch {
            if !allowances.contains(allowance) { allowances.insert(allowance, at: min(index, allowances.count)) }
            throw error
        }
    }

    public func setAllowanceDays(_ days: Int, reason: String) async throws {
        guard ClientCapabilities.allowanceDays.contains(days) else { return }
        _ = try await gateway.command(
            .v2,
            "approval.allowance.days.set",
            payload: ["days": .number(Double(days))],
            options: ManageCommandOptions(risk: "medium", confirmReason: reason)
        )
        allowanceDays = days
    }

    public func summary(categoryLabel: (String) -> String) -> MemorySummary? {
        guard phase == .loaded else { return nil }
        let shown = MemoryOrganizer.groups(overview?.memories ?? [], categoryLabel: categoryLabel)
        return MemorySummary(memories: shown.reduce(0) { $0 + $1.items.count })
    }

    public func setCapturePaused(_ paused: Bool, reason: String) async throws {
        _ = try await gateway.command(
            .v2,
            "memory.settings.set",
            payload: ["capturePaused": .bool(paused)],
            options: ManageCommandOptions(confirmReason: reason)
        )
        await load()
    }

    public func basis(_ item: MemoryItem) -> MemoryBasis {
        MemoryOrganizer.basis(item, imports: overview?.imports ?? [])
    }
}
