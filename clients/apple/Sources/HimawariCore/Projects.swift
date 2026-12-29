import Foundation

public enum ProjectState: String, Decodable, Sendable {
    case notStarted = "not_started"
    case working
    case checking
    case overBudget = "over_budget"
    case stuck
    case stopped
    case unfinished
    case asking
    case waitingMerge = "waiting_merge"
    case merging
    case waiting
    case done

    public init(from decoder: any Decoder) throws {
        self = ProjectState(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .notStarted
    }

    public var isBusy: Bool { self == .working || self == .checking }

    public var isAnsweredByTheCoordinator: Bool {
        switch self {
        case .notStarted, .waiting, .overBudget, .stopped, .done: true
        case .working, .checking, .stuck, .unfinished, .asking, .waitingMerge, .merging: false
        }
    }

    public var group: ProjectLineGroup {
        switch self {
        case .overBudget, .stuck, .stopped, .unfinished, .asking, .waitingMerge: .needsYou
        case .notStarted, .working, .checking, .waiting: .working
        case .merging: .merging
        case .done: .merged
        }
    }
}

public enum ProjectLineGroup: CaseIterable, Sendable {
    case needsYou
    case working
    case merging
    case merged
}

public struct ProjectLine: Decodable, Sendable, Equatable {
    public let threadId: String?
    public let title: String
    public let state: ProjectState
    public let after: String?
    public let repairsMain: Bool
    public let updatedAt: Date

    public init(threadId: String?, title: String, state: ProjectState, after: String? = nil, repairsMain: Bool = false, updatedAt: Date) {
        self.threadId = threadId
        self.title = title
        self.state = state
        self.after = after
        self.repairsMain = repairsMain
        self.updatedAt = updatedAt
    }
}

public struct ProjectSummary: Decodable, Sendable, Equatable, Hashable, Identifiable {
    public let projectId: String
    public let name: String
    public let state: ProjectState
    public let updatedAt: Date

    public var id: String { projectId }

    public init(projectId: String, name: String, state: ProjectState, updatedAt: Date) {
        self.projectId = projectId
        self.name = name
        self.state = state
        self.updatedAt = updatedAt
    }
}

public struct ProjectList: Decodable, Sendable, Equatable {
    public let projects: [ProjectSummary]

    public static func decode(_ data: Data) throws -> ProjectList {
        try gatewayPayload(ProjectList.self, from: data)
    }
}

public enum ProjectOutcome: String, Decodable, Sendable {
    case met
    case unmet
    case unchecked
}

public struct ProjectCheckKey: Decodable, Sendable, Equatable, Hashable {
    public let checkId: String
    public let number: Int

    public init(checkId: String, number: Int) {
        self.checkId = checkId
        self.number = number
    }
}

public struct ProjectRequirement: Decodable, Sendable, Equatable {
    public let text: String
    public let outcome: ProjectOutcome?
    public let reason: String?
    public let check: ProjectCheckKey?

    public init(text: String, outcome: ProjectOutcome?, reason: String?, check: ProjectCheckKey?) {
        self.text = text
        self.outcome = outcome
        self.reason = reason
        self.check = check
    }
}

public struct ProjectVersion: Decodable, Sendable, Equatable, Hashable, Identifiable {
    public let number: Int
    public let title: String
    public let backTo: Int?
    public let createdAt: Date
    public let program: String?
    public let threadId: String

    public var id: Int { number }

    public init(number: Int, title: String, backTo: Int?, createdAt: Date, program: String?, threadId: String) {
        self.threadId = threadId
        self.number = number
        self.title = title
        self.backTo = backTo
        self.createdAt = createdAt
        self.program = program
    }
}

public enum ProjectPullState: String, Decodable, Sendable {
    case open
    case merged
    case closed
}

public enum ProjectPullCheckState: String, Decodable, Sendable {
    case running
    case passed
    case failed
    case notStarted = "not_started"
}

public struct ProjectPullCheck: Decodable, Sendable, Equatable {
    public let name: String
    public let url: URL?
    public let state: ProjectPullCheckState

    public init(name: String, url: URL?, state: ProjectPullCheckState) {
        self.name = name
        self.url = url
        self.state = state
    }
}

public struct ProjectPull: Decodable, Sendable, Equatable {
    public let number: Int
    public let title: String
    public let url: URL
    public let state: ProjectPullState
    public let items: [ProjectPullCheck]
    public let lookedAt: Date
    public let mergeCommit: String?

    public init(number: Int, title: String, url: URL, state: ProjectPullState, items: [ProjectPullCheck], lookedAt: Date, mergeCommit: String? = nil) {
        self.mergeCommit = mergeCommit
        self.number = number
        self.title = title
        self.url = url
        self.state = state
        self.items = items
        self.lookedAt = lookedAt
    }

    public func count(_ state: ProjectPullCheckState) -> Int { items.filter { $0.state == state }.count }
}

public struct ProjectGithub: Decodable, Sendable, Equatable {
    public let repository: String
    public let url: URL
    public let madeHere: Bool
    public let autoMerge: Bool
    public let pull: ProjectPull?

    public init(repository: String, url: URL, madeHere: Bool, autoMerge: Bool, pull: ProjectPull?) {
        self.autoMerge = autoMerge
        self.repository = repository
        self.url = url
        self.madeHere = madeHere
        self.pull = pull
    }
}

public struct ProjectOpens: Decodable, Sendable, Equatable {
    public let threadId: String
    public let version: Int?

    public init(threadId: String, version: Int?) {
        self.threadId = threadId
        self.version = version
    }
}

public struct ProjectPlan: Decodable, Sendable, Equatable {
    public struct Stage: Decodable, Sendable, Equatable {
        public enum State: String, Decodable, Sendable {
            case passed
            case now
            case later

            public init(from decoder: any Decoder) throws {
                self = State(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .later
            }
        }

        public let title: String
        public let state: State

        public init(title: String, state: State) {
            self.title = title
            self.state = state
        }
    }

    public struct Item: Decodable, Sendable, Equatable {
        public let text: String
        public let met: Bool
        public let stage: Int?

        public init(text: String, met: Bool, stage: Int? = nil) {
            self.text = text
            self.met = met
            self.stage = stage
        }
    }

    public struct Replaced: Decodable, Sendable, Equatable {
        public let messageId: String
        public let text: String

        public init(messageId: String, text: String) {
            self.messageId = messageId
            self.text = text
        }
    }

    public struct Chapter: Sendable, Equatable {
        public let title: String?
        public let items: [Item]
    }

    public let talkThreadId: String?
    public let waitsUntil: Date?
    public let finalCheck: Bool
    public let stages: [Stage]
    public let checklist: [Item]
    public let replaced: [Replaced]?

    public init(talkThreadId: String?, waitsUntil: Date? = nil, finalCheck: Bool = false, stages: [Stage] = [], checklist: [Item] = [], replaced: [Replaced]? = nil) {
        self.replaced = replaced
        self.talkThreadId = talkThreadId
        self.waitsUntil = waitsUntil
        self.finalCheck = finalCheck
        self.stages = stages
        self.checklist = checklist
    }

    public var met: Int { checklist.filter(\.met).count }

    public var chapters: [Chapter] {
        guard !stages.isEmpty else { return checklist.isEmpty ? [] : [Chapter(title: nil, items: checklist)] }
        let staged = stages.enumerated().map { index, stage in
            Chapter(title: stage.title, items: checklist.filter { $0.stage == index })
        }
        let rest = checklist.filter { item in item.stage.map { !stages.indices.contains($0) } ?? true }
        return (staged + [Chapter(title: nil, items: rest)]).filter { !$0.items.isEmpty }
    }
}

public struct ProjectFiles: Decodable, Sendable, Equatable {
    public struct File: Decodable, Sendable, Equatable, Identifiable {
        public let artifactId: String
        public let name: String

        public init(artifactId: String, name: String) {
            self.artifactId = artifactId
            self.name = name
        }

        public var id: String { artifactId }
    }

    public let given: [File]
    public let made: [File]

    public init(given: [File] = [], made: [File] = []) {
        self.given = given
        self.made = made
    }

    public var isEmpty: Bool { given.isEmpty && made.isEmpty }
}

public struct ProjectPage: Decodable, Sendable, Equatable {
    public let projectId: String
    public let name: String
    public let state: ProjectState
    public let updatedAt: Date
    public let threadId: String?
    public let program: String?
    public let requirements: [ProjectRequirement]
    public let lines: [ProjectLine]
    public let versions: [ProjectVersion]
    public let opens: ProjectOpens?
    public let github: ProjectGithub?
    public let spentMicros: Int
    public let orderSpentMicros: Int
    public let budgetMicros: Int?
    public let plan: ProjectPlan?
    public let files: ProjectFiles?

    public init(projectId: String, name: String, state: ProjectState, updatedAt: Date, threadId: String?, program: String?, requirements: [ProjectRequirement], lines: [ProjectLine] = [], versions: [ProjectVersion], opens: ProjectOpens? = nil, github: ProjectGithub? = nil, spentMicros: Int, orderSpentMicros: Int, budgetMicros: Int?, plan: ProjectPlan? = nil, files: ProjectFiles? = nil) {
        self.plan = plan
        self.files = files
        self.lines = lines
        self.opens = opens
        self.projectId = projectId
        self.name = name
        self.state = state
        self.updatedAt = updatedAt
        self.threadId = threadId
        self.program = program
        self.requirements = requirements
        self.versions = versions
        self.github = github
        self.spentMicros = spentMicros
        self.orderSpentMicros = orderSpentMicros
        self.budgetMicros = budgetMicros
    }

    public static func decode(_ data: Data) throws -> ProjectPage {
        try gatewayPayload(ProjectPage.self, from: data)
    }

    public var lacking: Int { requirements.filter { $0.outcome != .met }.count }

    public var allMet: Bool { state == .done && !requirements.isEmpty && lacking == 0 }

    public var newestFirst: [ProjectVersion] { versions.sorted { $0.number > $1.number } }

    public var waitingForYou: [ProjectLine] { lines.filter { [.asking, .waitingMerge, .overBudget].contains($0.state) } }

    public var underWay: [ProjectLine] { lines.filter { [.working, .checking, .merging, .stuck, .unfinished].contains($0.state) } }

    public var notStarted: [ProjectLine] { lines.filter { [.notStarted, .waiting, .stopped].contains($0.state) } }

    public var finished: [ProjectLine] { lines.filter { $0.state == .done } }

    public var hasSeveralLines: Bool { lines.count > 1 }

    public var lineGroups: [(group: ProjectLineGroup, lines: [ProjectLine])] {
        ProjectLineGroup.allCases.compactMap { group in
            let found = lines.filter { $0.state.group == group }
            return found.isEmpty ? nil : (group, found)
        }
    }
}

public struct ProjectLinePage: Decodable, Sendable, Equatable {
    public struct Conflict: Decodable, Sendable, Equatable {
        public let theirs: String
        public let ours: String
        public let together: String?
        public let question: String?
        public let choices: [String]

        public init(theirs: String, ours: String, together: String?, question: String?, choices: [String]) {
            self.theirs = theirs
            self.ours = ours
            self.together = together
            self.question = question
            self.choices = choices
        }
    }

    public struct Fix: Decodable, Sendable, Equatable {
        public let checks: [String]
        public let fixed: Bool

        public init(checks: [String], fixed: Bool) {
            self.checks = checks
            self.fixed = fixed
        }
    }

    public struct Step: Decodable, Sendable, Equatable {
        public let text: String
        public let done: Bool

        public init(text: String, done: Bool) {
            self.text = text
            self.done = done
        }
    }

    public struct Letter: Decodable, Sendable, Equatable {
        public let from: String
        public let to: String
        public let about: String
        public let text: String
        public let at: Date
        public let answered: Bool

        public init(from: String, to: String, about: String, text: String, at: Date, answered: Bool) {
            self.from = from
            self.to = to
            self.about = about
            self.text = text
            self.at = at
            self.answered = answered
        }
    }

    public struct Exchange: Sendable, Equatable {
        public let with: String
        public let about: String
        public let letters: [Letter]
    }

    public let projectId: String
    public let threadId: String
    public let title: String
    public let state: ProjectState
    public let after: String?
    public let branch: String?
    public let requirements: [ProjectRequirement]
    public let pull: ProjectPull?
    public let conflict: Conflict?
    public let fixes: [Fix]
    private let steps: [Step]?
    private let takenOver: Bool?
    private let letters: [Letter]?

    public init(projectId: String, threadId: String, title: String, state: ProjectState, after: String? = nil, branch: String?, requirements: [ProjectRequirement], pull: ProjectPull?, conflict: Conflict? = nil, fixes: [Fix] = [], steps: [Step] = [], takenOver: Bool = false, letters: [Letter] = []) {
        self.projectId = projectId
        self.threadId = threadId
        self.title = title
        self.state = state
        self.after = after
        self.branch = branch
        self.requirements = requirements
        self.pull = pull
        self.conflict = conflict
        self.fixes = fixes
        self.steps = steps
        self.takenOver = takenOver
        self.letters = letters
    }

    public var plannedSteps: [Step] { steps ?? [] }

    public var stepNow: Step? { state.isBusy ? plannedSteps.first { !$0.done } : nil }

    public var changedHands: Bool { takenOver ?? false }

    public var exchanges: [Exchange] {
        var found: [Exchange] = []
        for letter in letters ?? [] {
            let other = letter.from == title ? letter.to : letter.from
            if let index = found.firstIndex(where: { $0.with == other && $0.about == letter.about }) {
                found[index] = Exchange(with: other, about: letter.about, letters: found[index].letters + [letter])
            } else {
                found.append(Exchange(with: other, about: letter.about, letters: [letter]))
            }
        }
        return found
    }

    public static func decode(_ data: Data) throws -> ProjectLinePage {
        try gatewayPayload(ProjectLinePage.self, from: data)
    }
}

public struct ProjectMainBranch: Decodable, Sendable, Equatable {
    public struct Merged: Decodable, Sendable, Equatable {
        public let number: Int
        public let title: String
        public let url: URL
        public let version: Int?
        public let mergedAt: Date

        public init(number: Int, title: String, url: URL, version: Int?, mergedAt: Date) {
            self.number = number
            self.title = title
            self.url = url
            self.version = version
            self.mergedAt = mergedAt
        }
    }

    public let repository: String
    public let url: URL
    public let items: [ProjectPullCheck]
    public let merged: [Merged]

    public init(repository: String, url: URL, items: [ProjectPullCheck], merged: [Merged]) {
        self.repository = repository
        self.url = url
        self.items = items
        self.merged = merged
    }

    public static func decode(_ data: Data) throws -> ProjectMainBranch {
        try gatewayPayload(ProjectMainBranch.self, from: data)
    }
}

public struct ProjectProof: Decodable, Sendable, Equatable {
    public struct Picture: Decodable, Sendable, Equatable {
        public let mediaType: String
        public let data: Data

        public init(mediaType: String, data: Data) {
            self.mediaType = mediaType
            self.data = data
        }
    }

    public struct Evidence: Decodable, Sendable, Equatable {
        public let title: String
        public let text: String?
        public let images: [Picture]

        public init(title: String, text: String?, images: [Picture]) {
            self.title = title
            self.text = text
            self.images = images
        }
    }

    public let text: String
    public let outcome: ProjectOutcome?
    public let reason: String?
    public let evidence: [Evidence]

    public init(text: String, outcome: ProjectOutcome?, reason: String?, evidence: [Evidence]) {
        self.text = text
        self.outcome = outcome
        self.reason = reason
        self.evidence = evidence
    }

    public static func decode(_ data: Data) throws -> ProjectProof {
        try gatewayPayload(ProjectProof.self, from: data)
    }
}

public struct ProjectChangedFile: Decodable, Sendable, Equatable, Identifiable {
    public enum Kind: String, Decodable, Sendable {
        case lines
        case binary
        case tooLarge = "too_large"
    }

    public let path: String
    public let previousPath: String?
    public let kind: Kind
    public let added: Int
    public let removed: Int
    public let hunks: [OwnerFileDiff.Hunk]

    public var id: String { path }

    public init(path: String, previousPath: String?, kind: Kind, added: Int, removed: Int, hunks: [OwnerFileDiff.Hunk]) {
        self.path = path
        self.previousPath = previousPath
        self.kind = kind
        self.added = added
        self.removed = removed
        self.hunks = hunks
    }
}

public struct ProjectLineChanges: Decodable, Sendable, Equatable {
    public let files: [ProjectChangedFile]

    public static func decode(_ data: Data) throws -> ProjectLineChanges {
        try gatewayPayload(ProjectLineChanges.self, from: data)
    }
}

public struct ProjectChanges: Decodable, Sendable, Equatable {
    public let version: Int?
    public let since: Int?
    public let files: [ProjectChangedFile]

    public init(version: Int?, since: Int?, files: [ProjectChangedFile]) {
        self.version = version
        self.since = since
        self.files = files
    }

    public static func decode(_ data: Data) throws -> ProjectChanges {
        try gatewayPayload(ProjectChanges.self, from: data)
    }
}

public struct ProjectPlace: Decodable, Sendable, Equatable {
    public enum Kind: String, Decodable, Sendable {
        case directory
        case text
        case binary
        case tooLarge = "too_large"
        case missing
    }

    public struct Entry: Decodable, Sendable, Equatable, Identifiable {
        public let name: String
        public let directory: Bool
        public let sizeBytes: Int

        public var id: String { name }

        public init(name: String, directory: Bool, sizeBytes: Int) {
            self.name = name
            self.directory = directory
            self.sizeBytes = sizeBytes
        }
    }

    public let path: String
    public let kind: Kind
    public let sizeBytes: Int
    public let text: String?
    public let entries: [Entry]

    public init(path: String, kind: Kind, sizeBytes: Int, text: String?, entries: [Entry]) {
        self.path = path
        self.kind = kind
        self.sizeBytes = sizeBytes
        self.text = text
        self.entries = entries
    }

    public static func decode(_ data: Data) throws -> ProjectPlace {
        try gatewayPayload(ProjectPlace.self, from: data)
    }

    public static func child(_ name: String, of folder: String) -> String {
        folder.isEmpty ? name : "\(folder)/\(name)"
    }
}

public struct ProjectCommand: Decodable, Sendable, Equatable, Identifiable {
    public enum State: String, Decodable, Sendable {
        case running
        case done
        case failed
    }

    public let id: String
    public let text: String
    public let output: String
    public let state: State

    public init(id: String, text: String, output: String, state: State) {
        self.id = id
        self.text = text
        self.output = output
        self.state = state
    }
}

public struct ProjectOutput: Decodable, Sendable, Equatable {
    public let commands: [ProjectCommand]

    public static func decode(_ data: Data) throws -> ProjectOutput {
        try gatewayPayload(ProjectOutput.self, from: data)
    }
}
