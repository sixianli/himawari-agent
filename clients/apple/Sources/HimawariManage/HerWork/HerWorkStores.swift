import Foundation
import HimawariCore
import Observation

public enum LoadPhase: Equatable, Sendable {
    case loading
    case loaded
    case unsupported
    case failed
}

func unsupported(_ error: Error) -> Bool {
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
            try await gateway.read(.v2, "decision.spoken.read", payload: ["messageId": .string(id)], decode: SpokenExplanation.decode)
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
    public private(set) var available = true
    public private(set) var loadingMore = false
    public var section: OwnerFile.Section = .files
    public var search = ""

    private var pages: [OwnerFileQuery: OwnerFilePage] = [:]
    private var heldFiles: [String: [HeldFile]] = [:]
    private var keptPaths: [String: Set<String>] = [:]
    private var failures: Set<OwnerFileQuery> = []

    @ObservationIgnored private let read: (OwnerFileQuery, String?, Int) async throws -> OwnerFilePage
    @ObservationIgnored private let fetch: (OwnerFile) async throws -> Data
    @ObservationIgnored private let readVersions: (String) async throws -> [OwnerFile]
    @ObservationIgnored private let readDiff: (String, String?) async throws -> OwnerFileDiff
    @ObservationIgnored private let readHeld: (String) async throws -> HeldFileChange

    public init(gateway: ManageGateway, api: DeviceAPI) {
        readHeld = { approvalId in
            let payload: JSONValue = ["approvalRequestId": .string(approvalId)]
            return try await gateway.read(.v2, "files.held.read", payload: payload, decode: HeldFileChange.decode)
        }
        readDiff = { fileId, baseId in
            let payload: JSONValue = ["fileId": .string(fileId), "baseFileId": baseId.map { .string($0) } ?? .null]
            return try await gateway.read(.v2, "files.diff.read", payload: payload, decode: OwnerFileDiff.decode)
        }
        readVersions = { fileId in
            let payload: JSONValue = ["fileId": .string(fileId)]
            return try await gateway.read(.v2, "files.versions.read", payload: payload, decode: OwnerFileVersions.decode).versions
        }
        read = { query, cursor, limit in
            let payload: JSONValue = [
                "section": query.payload.section.map { .string($0) } ?? .null,
                "before": cursor.map { .string($0) } ?? .null,
                "limit": .number(Double(limit)),
                "search": query.payload.search.map { .string($0) } ?? .null,
            ]
            return try await gateway.read(.v2, "files.section.read", payload: payload, decode: OwnerFilePage.decode)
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
        read = { query, _, limit in
            guard let shown else { throw ManageGatewayError.unknownType(.v2, "files.section.read") }
            var paths: Set<String> = []
            let newest = shown.filter { paths.insert("\($0.threadId)/\($0.name)").inserted }
            return OwnerFilePage(files: Array(Self.demo(newest, query).prefix(limit)), nextCursor: nil)
        }
        fetch = { file in contents[file.fileId] ?? Data() }
        readVersions = { fileId in
            guard let file = (shown ?? []).first(where: { $0.fileId == fileId }) else { return [] }
            return (shown ?? []).filter { $0.threadId == file.threadId && $0.name == file.name }.sorted { $0.version > $1.version }
        }
        available = files != nil
    }

    private static func demo(_ files: [OwnerFile], _ query: OwnerFileQuery) -> [OwnerFile] {
        func section(_ file: OwnerFile) -> OwnerFile.Section { file.section ?? (file.kind == .image ? .photos : .files) }
        return files.filter { file in
            switch query {
            case .section(let wanted): section(file) == wanted
            case .search(let words): file.name.localizedStandardContains(words) || file.shownName.localizedStandardContains(words)
            }
        }
    }

    public var query: OwnerFileQuery { OwnerFileQuery(section: section, search: search) }
    public var files: [OwnerFile] { pages[query]?.files ?? [] }
    public var hasMore: Bool { pages[query]?.nextCursor != nil }
    public var phase: LoadPhase { phase(of: query) }

    private func phase(of query: OwnerFileQuery) -> LoadPhase {
        if !available { return .unsupported }
        if pages[query] != nil { return .loaded }
        return failures.contains(query) ? .failed : .loading
    }

    public func load() async { await load(query, limit: OwnerFilePage.pageLimit) }

    private func load(_ wanted: OwnerFileQuery, limit: Int) async {
        failures.remove(wanted)
        do {
            let page = try await read(wanted, nil, limit)
            available = true
            if case .search = wanted {
                guard wanted == query else { return }
                pages = pages.filter { if case .search = $0.key { false } else { true } }
            }
            pages[wanted] = page
        } catch {
            if unsupported(error) {
                available = false
            } else if !Task.isCancelled {
                failures.insert(wanted)
            }
        }
    }

    public func loadMore() async {
        let wanted = query
        guard let shown = pages[wanted], let cursor = shown.nextCursor, !loadingMore else { return }
        loadingMore = true
        defer { loadingMore = false }
        guard let page = try? await read(wanted, cursor, OwnerFilePage.pageLimit), pages[wanted]?.nextCursor == cursor else { return }
        let added = page.files.filter { file in !shown.files.contains { $0.fileId == file.fileId } }
        pages[wanted] = OwnerFilePage(files: shown.files + added, nextCursor: page.nextCursor)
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

    func deletion(approvalId: String) -> HeldDeletion? {
        guard let files = heldFiles[approvalId], !files.isEmpty else { return nil }
        return HeldDeletion(files: files, kept: keptPaths[approvalId] ?? [])
    }

    func readDeletion(approvalId: String) async {
        guard let files = try? await readHeld(approvalId).files else { return }
        heldFiles[approvalId] = files
    }

    func toggleKept(_ path: String, approvalId: String) {
        keptPaths[approvalId, default: []].formSymmetricDifference([path])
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
