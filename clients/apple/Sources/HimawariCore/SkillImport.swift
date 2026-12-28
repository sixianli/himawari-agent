import Foundation

public struct SkillConnection: Decodable, Sendable, Equatable, Identifiable {
    public let name: String
    public let url: String
    public var id: String { name }

    public init(name: String, url: String) {
        self.name = name
        self.url = url
    }
}

public struct OwnerSkillPackage: Decodable, Sendable, Equatable {
    public let name: String
    public let title: String
    public let version: String?
    public let skills: [String]
    public let connections: [SkillConnection]

    public init(name: String, title: String, version: String?, skills: [String], connections: [SkillConnection]) {
        self.name = name
        self.title = title
        self.version = version
        self.skills = skills
        self.connections = connections
    }
}

public struct SkillImportPreview: Decodable, Sendable, Equatable {
    public enum Format: String, Decodable, Sendable {
        case skill
        case agentPlugins = "agent-plugins"
        case claude
        case codex
    }

    public enum State: String, Decodable, Sendable {
        case new, changed, same
    }

    public enum LeftOutKind: String, Decodable, Sendable {
        case automaticCommand = "automatic-command"
        case command
        case agent
        case interface
        case localProgram = "local-program"
    }

    public struct Skill: Decodable, Sendable, Equatable, Identifiable {
        public let name: String
        public let title: String
        public let description: String
        public let state: State
        public let replaces: String?
        public let files: [OwnerSkillDetail.File]
        public let changes: [OwnerSkillDiff.File]
        public var id: String { name }

        public init(name: String, title: String, description: String, state: State, replaces: String?, files: [OwnerSkillDetail.File], changes: [OwnerSkillDiff.File] = []) {
            self.name = name
            self.title = title
            self.description = description
            self.state = state
            self.replaces = replaces
            self.files = files
            self.changes = changes
        }
    }

    public struct Unreadable: Decodable, Sendable, Equatable {
        public let name: String
        public let problem: String

        public init(name: String, problem: String) {
            self.name = name
            self.problem = problem
        }
    }

    public struct LeftOut: Decodable, Sendable, Equatable {
        public let kind: LeftOutKind
        public let count: Int

        public init(kind: LeftOutKind, count: Int) {
            self.kind = kind
            self.count = count
        }
    }

    public struct Package: Decodable, Sendable, Equatable {
        public let format: Format
        public let name: String
        public let title: String
        public let version: String?
        public let skills: [Skill]
        public let unreadable: [Unreadable]
        public let connections: [SkillConnection]
        public let leftOut: [LeftOut]

        public init(format: Format, name: String, title: String, version: String?, skills: [Skill], unreadable: [Unreadable] = [], connections: [SkillConnection] = [], leftOut: [LeftOut] = []) {
            self.format = format
            self.name = name
            self.title = title
            self.version = version
            self.skills = skills
            self.unreadable = unreadable
            self.connections = connections
            self.leftOut = leftOut
        }

        public var changesAnything: Bool { skills.contains { $0.state != .same } }
    }

    public let digest: String
    public let problem: String?
    public let package: Package?

    public init(digest: String, problem: String?, package: Package?) {
        self.digest = digest
        self.problem = problem
        self.package = package
    }

    public static func decode(_ data: Data) throws -> SkillImportPreview {
        try gatewayPayload(SkillImportPreview.self, from: data)
    }
}
