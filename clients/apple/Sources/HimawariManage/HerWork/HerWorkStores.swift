import Foundation
import HimawariCore
import Observation

public enum LoadPhase: Equatable, Sendable {
    case loading
    case loaded
    case unsupported
    case failed
}

private func unsupported(_ error: Error) -> Bool {
    guard let error = error as? ManageGatewayError else { return false }
    switch error {
    case .unknownType, .notOnPhone: return true
    case .rejected(let status, _, _): return status == 501
    case .malformedResponse: return false
    }
}

@MainActor
@Observable
public final class SpokenExplanationStore {
    public private(set) var phase: LoadPhase = .loading
    public private(set) var explanation: SpokenExplanation?
    public private(set) var saving = false
    public var failedSave = false

    @ObservationIgnored private let messageId: String
    @ObservationIgnored private let read: (String) async throws -> SpokenExplanation
    @ObservationIgnored private let send: (String, SpokenRating?) async throws -> Void

    public init(gateway: ManageGateway, messageId: String) {
        self.messageId = messageId
        read = { id in
            try SpokenExplanation.decode(try await gateway.read(.v2, "decision.spoken.read", payload: ["messageId": .string(id)]))
        }
        send = { id, rating in
            _ = try await gateway.command(
                .v2,
                "decision.spoken.rate",
                payload: ["messageId": .string(id), "rating": rating.map { .string($0.rawValue) } ?? .null],
                options: ManageCommandOptions(confirmReason: M.whyTitle)
            )
        }
    }

    init(explanation: SpokenExplanation?, failing: Bool = false) {
        messageId = explanation?.messageId ?? "demo"
        let shown = explanation
        read = { _ in
            guard let shown else { throw ManageGatewayError.rejected(status: 404, code: nil) }
            return shown
        }
        send = { _, _ in
            if failing { throw ManageGatewayError.rejected(status: 409, code: nil) }
        }
        self.explanation = explanation
        phase = explanation == nil ? .failed : .loaded
    }

    public func load() async {
        do {
            explanation = try await read(messageId)
            phase = .loaded
        } catch {
            if explanation == nil { phase = unsupported(error) ? .unsupported : .failed }
        }
    }

    @discardableResult
    public func rate(_ rating: SpokenRating?) async -> Bool {
        guard var current = explanation, current.rating != rating, !saving else { return false }
        let before = current.rating
        current.rating = rating
        explanation = current
        saving = true
        defer { saving = false }
        do {
            try await send(messageId, rating)
            return true
        } catch {
            current.rating = before
            explanation = current
            failedSave = true
            return false
        }
    }
}

@MainActor
@Observable
public final class OwnerFilesStore {
    public private(set) var phase: LoadPhase = .loading
    public private(set) var files: [OwnerFile] = []
    public private(set) var latest: [OwnerFile] = []
    public private(set) var loadingMore = false
    public var filter: OwnerFileFilter = .all
    public var search = ""

    private struct Query: Equatable {
        let filter: OwnerFileFilter
        let search: String
    }

    @ObservationIgnored private var shown: Query?
    @ObservationIgnored private var nextCursor: String?
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private let read: (OwnerFileFilter, String, String?) async throws -> OwnerFilePage
    @ObservationIgnored private let fetch: (OwnerFile) async throws -> Data
    @ObservationIgnored private let readVersions: (String) async throws -> [OwnerFile]
    @ObservationIgnored private let readDiff: (String, String?) async throws -> OwnerFileDiff
    @ObservationIgnored private let readHeld: (String) async throws -> HeldFileChange

    public init(gateway: ManageGateway, api: DeviceAPI) {
        readHeld = { approvalId in
            let payload: JSONValue = ["approvalRequestId": .string(approvalId)]
            return try HeldFileChange.decode(try await gateway.read(.v2, "files.held.read", payload: payload))
        }
        readDiff = { fileId, baseId in
            let payload: JSONValue = ["fileId": .string(fileId), "baseFileId": baseId.map { .string($0) } ?? .null]
            return try OwnerFileDiff.decode(try await gateway.read(.v2, "files.diff.read", payload: payload))
        }
        readVersions = { fileId in
            let payload: JSONValue = ["fileId": .string(fileId)]
            return try OwnerFileVersions.decode(try await gateway.read(.v2, "files.versions.read", payload: payload)).versions
        }
        read = { filter, search, cursor in
            let query = search.trimmingCharacters(in: .whitespacesAndNewlines)
            let payload: JSONValue = [
                "kind": filter.payload.kind.map { .string($0) } ?? .null,
                "origin": filter.payload.origin.map { .string($0) } ?? .null,
                "before": cursor.map { .string($0) } ?? .null,
                "limit": .number(Double(OwnerFilePage.pageLimit)),
                "search": query.isEmpty ? .null : .string(query),
            ]
            return try OwnerFilePage.decode(try await gateway.read(.v2, "files.list.read", payload: payload))
        }
        fetch = { file in
            try await api.http.send(DeviceRequest(method: "GET", path: "files/content/\(file.fileId)"))
        }
    }

    public convenience init(api: DeviceAPI, confirmKey: DeviceKeySigner) {
        self.init(gateway: ManageGateway(transport: SignedDeviceTransport(http: api.http, confirmKey: confirmKey)), api: api)
    }

    init(files: [OwnerFile]?, diffs: [String: OwnerFileDiff] = [:], contents: [String: Data] = [:], held: [String: HeldFileChange] = [:]) {
        let shown = files
        readHeld = { approvalId in
            guard let change = held[approvalId] else { throw ManageGatewayError.unknownType(.v2, "files.held.read") }
            return change
        }
        readDiff = { fileId, baseId in
            guard let diff = diffs[baseId.map { "\(fileId)|\($0)" } ?? fileId] else {
                throw ManageGatewayError.unknownType(.v2, "files.diff.read")
            }
            return diff
        }
        read = { filter, search, _ in
            guard let shown else { throw ManageGatewayError.unknownType(.v2, "files.list.read") }
            let kept = shown.filter { file in
                switch filter {
                case .all: true
                case .kind(let kind): file.kind == kind
                case .uploaded: file.origin == .uploaded
                }
            }
            return OwnerFilePage(files: OwnerFileFilter.matching(kept, search: search), nextCursor: nil)
        }
        fetch = { file in contents[file.fileId] ?? Data() }
        readVersions = { fileId in
            guard let file = (shown ?? []).first(where: { $0.fileId == fileId }) else { return [] }
            return (shown ?? []).filter { $0.threadId == file.threadId && $0.name == file.name }.sorted { $0.version > $1.version }
        }
        self.files = files ?? []
        latest = Self.latest(of: self.files)
        phase = files == nil ? .unsupported : .loaded
    }

    public static let latestShown = 3

    private static func latest(of files: [OwnerFile]) -> [OwnerFile] {
        Array(files.filter(\.canOpen).prefix(latestShown))
    }

    public var hasMore: Bool { nextCursor != nil }

    public func load() async {
        generation += 1
        let mine = generation
        let wanted = Query(filter: filter, search: search.trimmingCharacters(in: .whitespacesAndNewlines))
        if let shown, shown.filter != wanted.filter { forget() }
        if phase == .failed { phase = .loading }
        do {
            let page = try await read(wanted.filter, wanted.search, nil)
            guard mine == generation else { return }
            files = page.files
            if filter == .all, search.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { latest = Self.latest(of: page.files) }
            nextCursor = page.nextCursor
            shown = wanted
            phase = .loaded
        } catch {
            guard mine == generation else { return }
            if unsupported(error) {
                phase = .unsupported
            } else if shown != wanted {
                forget()
                phase = .failed
            }
        }
    }

    private func forget() {
        files = []
        nextCursor = nil
        shown = nil
        phase = .loading
    }

    public func loadMore() async {
        guard let cursor = nextCursor, !loadingMore else { return }
        let mine = generation
        loadingMore = true
        defer { loadingMore = false }
        guard let page = try? await read(filter, search, cursor), mine == generation else { return }
        files += page.files.filter { file in !files.contains { $0.fileId == file.fileId } }
        nextCursor = page.nextCursor
    }

    public func localCopy(_ file: OwnerFile) async throws -> URL {
        try LocalFileName.write(try await fetch(file), fileId: file.fileId, name: file.name, mediaType: file.mediaType)
    }

    public func versions(of file: OwnerFile) async throws -> [OwnerFile] {
        try await readVersions(file.fileId)
    }

    public func changes(of file: OwnerFile, since base: OwnerFile?) async throws -> OwnerFileDiff {
        try await readDiff(file.fileId, base?.fileId)
    }

    public func file(id fileId: String) async throws -> OwnerFile? {
        try await readVersions(fileId).first { $0.fileId == fileId }
    }

    public func heldChange(approvalId: String) async throws -> HeldFileChange {
        try await readHeld(approvalId)
    }

    public func changeCounts(ofFileId fileId: String) async -> OwnerFileDiff? {
        try? await readDiff(fileId, nil)
    }

    public func content(of file: OwnerFile) async throws -> Data {
        try await fetch(file)
    }

    public func openCopy(_ file: OwnerFile) async throws -> URL {
        let kept = LocalFileName.location(fileId: file.fileId, name: file.name, mediaType: file.mediaType)
        if FileManager.default.fileExists(atPath: kept.path) { return kept }
        return try await localCopy(file)
    }
}
