#if canImport(SQLite3)
import Foundation

public enum FileWords: Sendable, Equatable {
    case read(String)
    case unreadable
}

public final class FileCatalog {
    static let schema = 1
    private let database: CatalogDatabase

    public static func location(under directory: URL) -> URL {
        directory.appendingPathComponent("file-catalog.sqlite")
    }

    public static func remove(at file: URL) {
        CatalogDatabase.remove(at: file)
    }

    public static func exists(at file: URL) -> Bool {
        CatalogDatabase.exists(at: file)
    }

    public static func existing(at file: URL) throws -> FileCatalog? {
        exists(at: file) ? try FileCatalog(file: file, creating: false) : nil
    }

    public convenience init(creatingAt file: URL) throws {
        try self.init(file: file, creating: true)
    }

    private init(file: URL, creating: Bool) throws {
        database = try CatalogDatabase(file: file, creating: creating, schema: Self.schema, tables: ["file"], build: [
            "CREATE TABLE file (id TEXT PRIMARY KEY, folder TEXT NOT NULL, version TEXT NOT NULL, readable REAL NOT NULL, text TEXT NOT NULL, folded TEXT NOT NULL) WITHOUT ROWID",
            "CREATE INDEX file_by_folder ON file (folder)",
        ])
    }

    public func versions(in folderId: String) throws -> [String: (version: String, readable: Bool)] {
        var found: [String: (version: String, readable: Bool)] = [:]
        try database.rows("SELECT id, version, readable FROM file WHERE folder = ?", [.text(folderId)]) {
            found[CatalogDatabase.text($0, 0)] = (CatalogDatabase.text($0, 1), CatalogDatabase.number($0, 2) > 0)
        }
        return found
    }

    public func keep(_ words: FileWords, of address: FileAddress, version: String) throws {
        let text = if case let .read(text) = words { text } else { "" }
        try database.run(
            "INSERT INTO file (id, folder, version, readable, text, folded) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET version = excluded.version, readable = excluded.readable, text = excluded.text, folded = excluded.folded",
            [.text(address.id), .text(address.folderId), .text(version), .number(words == .unreadable ? 0 : 1), .text(text), .text(PhotoSearch.folded(text))]
        )
    }

    public func matches(_ words: [String], in folderId: String) throws -> [String: [String]] {
        var found: [String: [String]] = [:]
        for word in words {
            try database.rows("SELECT id FROM file WHERE folder = ? AND instr(folded, ?) > 0", [.text(folderId), .text(PhotoSearch.folded(word))]) {
                found[CatalogDatabase.text($0, 0), default: []].append(word)
            }
        }
        return found
    }

    public func text(of address: FileAddress) throws -> String? {
        var found: String?
        try database.rows("SELECT text FROM file WHERE id = ?", [.text(address.id)]) { found = CatalogDatabase.text($0, 0) }
        return found
    }

    public func forget(_ ids: [String]) throws {
        for start in stride(from: 0, to: ids.count, by: CatalogDatabase.changesAtOnce) {
            try database.transaction {
                for id in ids[start ..< min(start + CatalogDatabase.changesAtOnce, ids.count)] {
                    try database.run("DELETE FROM file WHERE id = ?", [.text(id)])
                }
            }
        }
    }

    public func forgetFolders(except folderIds: [String]) throws {
        var present: [String] = []
        try database.rows("SELECT DISTINCT folder FROM file") { present.append(CatalogDatabase.text($0, 0)) }
        for folder in present where !folderIds.contains(folder) {
            try database.run("DELETE FROM file WHERE folder = ?", [.text(folder)])
        }
    }
}
#endif
