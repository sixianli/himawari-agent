import Foundation
import HimawariCore
import Observation

@MainActor
@Observable
public final class ProjectsStore {
    public private(set) var phase: LoadPhase = .loading
    public private(set) var projects: [ProjectSummary] = []
    private(set) var seen: [String: ProjectPage] = [:]

    @ObservationIgnored private let readList: () async throws -> [ProjectSummary]
    @ObservationIgnored private let readPage: (String) async throws -> ProjectPage
    @ObservationIgnored private let readProof: (String, ProjectCheckKey) async throws -> ProjectProof
    @ObservationIgnored private let readChanges: (String, Int?) async throws -> ProjectChanges
    @ObservationIgnored private let readPlace: (String, Int?, String) async throws -> ProjectPlace
    @ObservationIgnored private let readOutput: (String) async throws -> [ProjectCommand]
    @ObservationIgnored private let readLine: (String, String) async throws -> ProjectLinePage
    @ObservationIgnored private let readLineChanges: (String, String) async throws -> [ProjectChangedFile]
    @ObservationIgnored private let readLineOutput: (String, String) async throws -> [ProjectCommand]
    @ObservationIgnored private let readMainBranch: (String) async throws -> ProjectMainBranch
    @ObservationIgnored private let sendMerge: (ProjectLinePage, ProjectPull, String) async throws -> Void
    @ObservationIgnored private let sendAutoMerge: (String, Bool) async throws -> Void
    @ObservationIgnored let program: ProjectProgramAccess
    @ObservationIgnored let shared: OwnerFilesStore

    public convenience init(api: DeviceAPI, confirmKey: DeviceKeySigner) {
        self.init(gateway: ManageGateway(transport: SignedDeviceTransport(http: api.http, confirmKey: confirmKey)), api: api)
    }

    public init(gateway: ManageGateway, api: DeviceAPI) {
        func line(_ projectId: String, _ threadId: String) -> JSONValue {
            ["projectId": .string(projectId), "threadId": .string(threadId)]
        }
        func pinned(_ version: Int?) -> JSONValue {
            version.map { .number(Double($0)) } ?? .null
        }
        readList = {
            try await gateway.read(.v2, "projects.list.read", decode: ProjectList.decode).projects
        }
        readPage = { projectId in
            try await gateway.read(.v2, "projects.page.read", payload: ["projectId": .string(projectId)], decode: ProjectPage.decode)
        }
        readProof = { projectId, check in
            let payload: JSONValue = [
                "projectId": .string(projectId),
                "checkId": .string(check.checkId),
                "number": .number(Double(check.number)),
            ]
            return try await gateway.read(.v2, "projects.check.read", payload: payload, decode: ProjectProof.decode)
        }
        readChanges = { projectId, version in
            let payload: JSONValue = ["projectId": .string(projectId), "version": pinned(version)]
            return try await gateway.read(.v2, "projects.changes.read", payload: payload, decode: ProjectChanges.decode)
        }
        readPlace = { projectId, version, path in
            let payload: JSONValue = ["projectId": .string(projectId), "version": pinned(version), "path": .string(path)]
            return try await gateway.read(.v2, "projects.files.read", payload: payload, decode: ProjectPlace.decode)
        }
        readOutput = { projectId in
            try await gateway.read(.v2, "projects.output.read", payload: ["projectId": .string(projectId)], decode: ProjectOutput.decode).commands
        }
        readLine = { projectId, threadId in
            try await gateway.read(.v2, "projects.line.read", payload: line(projectId, threadId), decode: ProjectLinePage.decode)
        }
        readLineChanges = { projectId, threadId in
            try await gateway.read(.v2, "projects.line.changes.read", payload: line(projectId, threadId), decode: ProjectLineChanges.decode).files
        }
        readLineOutput = { projectId, threadId in
            try await gateway.read(.v2, "projects.line.output.read", payload: line(projectId, threadId), decode: ProjectOutput.decode).commands
        }
        readMainBranch = { projectId in
            try await gateway.read(.v2, "projects.github.read", payload: ["projectId": .string(projectId)], decode: ProjectMainBranch.decode)
        }
        sendMerge = { line, pull, commit in
            _ = try await gateway.command(
                .v2,
                "projects.merge",
                payload: [
                    "projectId": .string(line.projectId),
                    "threadId": .string(line.threadId),
                    "number": .number(Double(pull.number)),
                    "headCommit": .string(commit),
                ],
                options: ManageCommandOptions(confirmReason: M.projectMergeReason(pull.number))
            )
        }
        sendAutoMerge = { projectId, on in
            _ = try await gateway.command(
                .v2,
                "projects.auto_merge.set",
                payload: ["projectId": .string(projectId), "on": .bool(on)],
                options: ManageCommandOptions(confirmReason: M.projectAutoMergeReason(on))
            )
        }
        program = ProjectProgramAccess(api: api)
        shared = OwnerFilesStore(gateway: gateway, api: api)
    }

    init(
        projects: [ProjectSummary]?,
        pages: [String: ProjectPage] = [:],
        proofs: [ProjectCheckKey: ProjectProof] = [:],
        changes: ProjectChanges? = nil,
        places: [String: ProjectPlace] = [:],
        commands: [ProjectCommand] = [],
        line: @escaping @MainActor (String) -> ProjectLinePage? = { _ in nil },
        mainBranch: ProjectMainBranch? = nil,
        merge: @escaping (ProjectLinePage, ProjectPull, String) async throws -> Void = { _, _, _ in },
        setAutoMerge: @escaping (String, Bool) async throws -> Void = { _, _ in },
        program: ProjectProgramAccess = ProjectProgramAccess(view: nil),
        shared: OwnerFilesStore = OwnerFilesStore(files: nil)
    ) {
        func unknown(_ type: String) -> ManageGatewayError { .unknownType(.v2, type) }
        readList = {
            guard let projects else { throw unknown("projects.list.read") }
            return projects
        }
        readPage = {
            guard let page = pages[$0] else { throw unknown("projects.page.read") }
            return page
        }
        readProof = { _, check in
            guard let proof = proofs[check] else { throw unknown("projects.check.read") }
            return proof
        }
        readChanges = { _, _ in
            guard let changes else { throw unknown("projects.changes.read") }
            return changes
        }
        readPlace = { _, _, path in
            guard let place = places[path] else { throw unknown("projects.files.read") }
            return place
        }
        readOutput = { _ in commands }
        readLine = { _, threadId in
            guard let line = await line(threadId) else { throw unknown("projects.line.read") }
            return line
        }
        readLineChanges = { _, _ in
            guard let changes else { throw unknown("projects.line.changes.read") }
            return changes.files
        }
        readLineOutput = { _, _ in commands }
        readMainBranch = { _ in
            guard let mainBranch else { throw unknown("projects.github.read") }
            return mainBranch
        }
        sendMerge = merge
        sendAutoMerge = setAutoMerge
        self.program = program
        self.shared = shared
        self.projects = projects ?? []
        seen = pages
        phase = projects == nil ? .unsupported : .loaded
    }

    public func load() async {
        do {
            projects = try await readList()
            phase = .loaded
        } catch {
            if unsupported(error) {
                phase = .unsupported
            } else if phase != .loaded {
                phase = .failed
            }
        }
    }

    func page(_ projectId: String) async throws -> ProjectPage {
        let page = try await readPage(projectId)
        if seen[projectId] != page { seen[projectId] = page }
        if phase != .unsupported, !projects.contains(where: { $0.projectId == projectId }) { await load() }
        return page
    }

    public func linkingMentions(_ text: String, _ projectIds: [String]) -> String {
        MentionedPlaces.linking(text, projectIds.compactMap { seen[$0] }.flatMap(\.mentionedPlaces))
    }

    func replacedWords(toldIn messageId: String) -> [String] {
        seen.values.flatMap { $0.plan?.replaced ?? [] }.filter { $0.messageId == messageId }.map(\.text)
    }

    func proof(_ projectId: String, check: ProjectCheckKey) async throws -> ProjectProof {
        try await readProof(projectId, check)
    }

    func changes(_ projectId: String, version: Int?) async throws -> [ProjectChangedFile] {
        try await readChanges(projectId, version).files
    }

    func changes(_ projectId: String, line threadId: String) async throws -> [ProjectChangedFile] {
        try await readLineChanges(projectId, threadId)
    }

    func output(_ projectId: String, line threadId: String?) async throws -> [ProjectCommand] {
        guard let threadId else { return try await readOutput(projectId) }
        return try await readLineOutput(projectId, threadId)
    }

    func line(_ projectId: String, _ threadId: String) async throws -> ProjectLinePage {
        try await readLine(projectId, threadId)
    }

    func mainBranch(_ projectId: String) async throws -> ProjectMainBranch {
        try await readMainBranch(projectId)
    }

    func merge(_ line: ProjectLinePage) async throws {
        guard let pull = line.pull, let commit = pull.mergeCommit else { return }
        try await sendMerge(line, pull, commit)
    }

    func setAutoMerge(_ projectId: String, _ on: Bool) async throws {
        try await sendAutoMerge(projectId, on)
    }

    func place(_ projectId: String, version: Int?, path: String) async throws -> ProjectPlace {
        try await readPlace(projectId, version, path)
    }
}

public struct ProjectProgramAccess: Sendable {
    let look: @Sendable (_ threadId: String, _ version: Int?) async throws -> ProjectProgramView
    let open: @Sendable (_ threadId: String, _ version: Int?) async throws -> ProjectProgramView
    let connect: @Sendable (_ threadId: String, _ port: Int) async throws -> any ProjectProgramConnection

    public init(api: DeviceAPI) {
        look = { try await api.projectProgram(threadId: $0, version: $1) }
        open = { try await api.openProjectProgram(threadId: $0, version: $1) }
        connect = { try await api.connectToProjectProgram(threadId: $0, port: $1) }
    }

    init(
        look: @escaping @Sendable (String, Int?) async throws -> ProjectProgramView,
        open: @escaping @Sendable (String, Int?) async throws -> ProjectProgramView,
        connect: @escaping @Sendable (String, Int) async throws -> any ProjectProgramConnection
    ) {
        self.look = look
        self.open = open
        self.connect = connect
    }

    init(view: ProjectProgramView?) {
        let answer: @Sendable (String, Int?) async throws -> ProjectProgramView = { _, _ in
            guard let view else { throw URLError(.cannotConnectToHost) }
            return view
        }
        look = answer
        open = answer
        connect = { _, _ in throw URLError(.cannotConnectToHost) }
    }
}
