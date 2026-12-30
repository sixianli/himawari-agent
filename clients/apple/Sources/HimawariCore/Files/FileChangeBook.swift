import Foundation

public enum FileChangeKind: String, Codable, Sendable {
    case saved
    case changed
    case deleted
}

struct FileChange: Codable, Equatable {
    let id: String
    let kind: FileChangeKind
    let folderId: String
    var path: String
    var made: String?
    let hasCopy: Bool
    let at: Date
    var undone = false

    var address: FileAddress { FileAddress(folderId: folderId, path: path) }
}

public final class FileChangeBook: @unchecked Sendable {
    static let keptDays = 30
    private static let list = "changes.json"

    private let directory: URL
    private let lock = NSLock()
    private let now: @Sendable () -> Date

    public init(directory: URL, now: @escaping @Sendable () -> Date = Date.init) {
        self.directory = directory
        self.now = now
    }

    public static func location(under directory: URL) -> URL {
        directory.appendingPathComponent("file-changes", isDirectory: true)
    }

    func change(_ id: String) throws -> FileChange? {
        try lock.withLock { try load()[id] }
    }

    func begin(_ change: FileChange, keeping original: URL?) throws {
        try lock.withLock {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            if let original {
                let copy = copy(of: change.id)
                try? FileManager.default.removeItem(at: copy)
                try FileManager.default.moveItem(at: original, to: copy)
                try protect(copy)
            }
            var changes = try load()
            let oldest = now().addingTimeInterval(-Double(Self.keptDays) * 86400)
            for old in changes.values where old.at < oldest {
                changes[old.id] = nil
                try? FileManager.default.removeItem(at: copy(of: old.id))
            }
            changes[change.id] = change
            try save(changes)
        }
    }

    func update(_ id: String, _ edit: (inout FileChange) -> Void) throws {
        try lock.withLock {
            var changes = try load()
            guard var change = changes[id] else { throw CocoaError(.fileNoSuchFile) }
            edit(&change)
            changes[id] = change
            try save(changes)
        }
    }

    func removeAll() throws {
        try lock.withLock {
            guard FileManager.default.fileExists(atPath: directory.path) else { return }
            try FileManager.default.removeItem(at: directory)
        }
    }

    func copy(of id: String) -> URL {
        directory.appendingPathComponent(Hashing.sha256(Data(id.utf8)).base64URLEncodedString())
    }

    private func load() throws -> [String: FileChange] {
        let file = directory.appendingPathComponent(Self.list)
        guard FileManager.default.fileExists(atPath: file.path) else { return [:] }
        return try JSONDecoder().decode([String: FileChange].self, from: Data(contentsOf: file))
    }

    private func save(_ changes: [String: FileChange]) throws {
        let file = directory.appendingPathComponent(Self.list)
        try JSONEncoder().encode(changes).write(to: file, options: .atomic)
        try protect(file)
    }

    private func protect(_ file: URL) throws {
        #if os(iOS)
        try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: file.path)
        #endif
    }
}
