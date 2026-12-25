import Foundation

public struct OwnerSkill: Decodable, Sendable, Equatable, Identifiable {
    public enum Origin: String, Decodable, Sendable {
        case owner
        case bundled
    }

    public enum Action: String, Sendable {
        case enable, disable, restore, delete
    }

    public let name: String
    public let title: String
    public let description: String
    public let origin: Origin
    public var enabled: Bool
    public let broken: Bool
    public let version: Int?

    public var id: String { name }

    public init(name: String, title: String, description: String, origin: Origin, enabled: Bool = true, broken: Bool = false, version: Int? = nil) {
        self.name = name
        self.title = title
        self.description = description
        self.origin = origin
        self.enabled = enabled
        self.broken = broken
        self.version = version
    }
}

public struct SkillsSnapshot: Decodable, Sendable, Equatable {
    public let skills: [OwnerSkill]

    public init(skills: [OwnerSkill]) {
        self.skills = skills
    }

    public static func decode(_ data: Data) throws -> SkillsSnapshot {
        try gatewayPayload(SkillsSnapshot.self, from: data)
    }
}

public struct OwnerSkillDetail: Decodable, Sendable, Equatable {
    public struct Quote: Decodable, Sendable, Equatable {
        public let text: String
        public let saidAt: Date

        public init(text: String, saidAt: Date) {
            self.text = text
            self.saidAt = saidAt
        }
    }

    public struct File: Decodable, Sendable, Equatable, Identifiable {
        public static let bodyPath = "SKILL.md"

        public let path: String
        public let text: String?
        public let sizeBytes: Int
        public var id: String { path }

        public init(path: String, text: String?, sizeBytes: Int) {
            self.path = path
            self.text = text
            self.sizeBytes = sizeBytes
        }
    }

    public struct Version: Decodable, Sendable, Equatable, Identifiable {
        public let version: Int
        public let reason: String?
        public let createdAt: Date
        public let current: Bool
        public var id: Int { version }

        public init(version: Int, reason: String?, createdAt: Date, current: Bool) {
            self.version = version
            self.reason = reason
            self.createdAt = createdAt
            self.current = current
        }
    }

    public let name: String
    public let hasBundled: Bool
    public let quotes: [Quote]
    public let reads: Int
    public let lastReadAt: Date?
    public let files: [File]
    public let versions: [Version]

    public init(name: String, hasBundled: Bool, quotes: [Quote], reads: Int, lastReadAt: Date?, files: [File], versions: [Version]) {
        self.name = name
        self.hasBundled = hasBundled
        self.quotes = quotes
        self.reads = reads
        self.lastReadAt = lastReadAt
        self.files = files
        self.versions = versions
    }

    public var body: String? { files.first { $0.path == File.bodyPath }?.text }
    public var otherFiles: [File] { files.filter { $0.path != File.bodyPath } }

    public static func decode(_ data: Data) throws -> OwnerSkillDetail {
        try gatewayPayload(OwnerSkillDetail.self, from: data)
    }
}

public struct OwnerSkillDiff: Decodable, Sendable, Equatable {
    public struct File: Decodable, Sendable, Equatable, Identifiable {
        public let path: String
        public let text: String?
        public let kind: OwnerFileDiff.Kind
        public let added: Int
        public let removed: Int
        public let beforeLineCount: Int
        public let afterLineCount: Int
        public let hunks: [OwnerFileDiff.Hunk]
        public var id: String { path }

        public init(path: String, text: String?, kind: OwnerFileDiff.Kind, added: Int, removed: Int, beforeLineCount: Int, afterLineCount: Int, hunks: [OwnerFileDiff.Hunk]) {
            self.path = path
            self.text = text
            self.kind = kind
            self.added = added
            self.removed = removed
            self.beforeLineCount = beforeLineCount
            self.afterLineCount = afterLineCount
            self.hunks = hunks
        }

        public func rows(expanded: Set<Int>) -> [OwnerFileDiff.Row] {
            guard kind == .lines else { return [] }
            let lines = text?.components(separatedBy: "\n") ?? []
            return OwnerFileDiff.rows(hunks: hunks, beforeLineCount: beforeLineCount, afterLineCount: afterLineCount, expanded: expanded) { _, newNumber in
                lines.indices.contains(newNumber - 1) ? lines[newNumber - 1] : nil
            }
        }
    }

    public let name: String
    public let version: Int
    public let files: [File]

    public init(name: String, version: Int, files: [File]) {
        self.name = name
        self.version = version
        self.files = files
    }

    public static func decode(_ data: Data) throws -> OwnerSkillDiff {
        try gatewayPayload(OwnerSkillDiff.self, from: data)
    }
}

public enum SkillReturn: Equatable, Sendable {
    case version(Int)
    case bundled

    public static func offered(viewing version: Int, detail: OwnerSkillDetail) -> SkillReturn? {
        guard let shown = detail.versions.first(where: { $0.version == version }) else { return nil }
        if !shown.current { return .version(version) }
        let earlier = detail.versions.map(\.version).filter { $0 < version }.max()
        return earlier.map(SkillReturn.version) ?? (detail.hasBundled ? .bundled : nil)
    }
}

public struct OwnerSkillArchive: Decodable, Sendable, Equatable {
    public enum Format: String, Decodable, Sendable, CaseIterable {
        case skill
        case plugin
    }

    public let fileName: String
    public let data: Data

    private enum CodingKeys: String, CodingKey {
        case fileName
        case data = "archiveBase64"
    }

    public init(fileName: String, data: Data) {
        self.fileName = fileName
        self.data = data
    }

    public static func decode(_ data: Data) throws -> OwnerSkillArchive {
        try gatewayPayload(OwnerSkillArchive.self, from: data)
    }

    public func write() throws -> URL {
        try LocalFileName.write(data, fileId: "skill-export-\(UUID().uuidString)", name: fileName, mediaType: "application/zip")
    }
}
