#if canImport(SQLite3)
import Foundation

public struct PhotoReadout: Sendable, Equatable {
    public let text: String
    public let scenes: [String: Double]

    public init(text: String, scenes: [String: Double]) {
        self.text = text
        self.scenes = scenes
    }
}

public final class PhotoCatalog {
    static let schema = 1
    private let database: CatalogDatabase

    public static func location(under directory: URL) -> URL {
        directory.appendingPathComponent("photo-catalog.sqlite")
    }

    public static func exists(at file: URL) -> Bool {
        CatalogDatabase.exists(at: file)
    }

    public static func remove(at file: URL) {
        CatalogDatabase.remove(at: file)
    }

    public static func existing(at file: URL) throws -> PhotoCatalog? {
        exists(at: file) ? try PhotoCatalog(file: file, creating: false) : nil
    }

    public convenience init(creatingAt file: URL) throws {
        try self.init(file: file, creating: true)
    }

    private init(file: URL, creating: Bool) throws {
        database = try CatalogDatabase(file: file, creating: creating, schema: Self.schema, tables: ["photo", "scene", "progress"], build: [
            "CREATE TABLE photo (asset TEXT PRIMARY KEY, version REAL NOT NULL, text TEXT NOT NULL, folded TEXT NOT NULL) WITHOUT ROWID",
            "CREATE TABLE scene (name TEXT NOT NULL, asset TEXT NOT NULL, confidence REAL NOT NULL, PRIMARY KEY (name, asset)) WITHOUT ROWID",
            "CREATE INDEX scene_by_asset ON scene (asset)",
            "CREATE TABLE progress (id INTEGER PRIMARY KEY CHECK (id = 1), read_back_to REAL NOT NULL)",
        ])
    }

    public func versions() throws -> [String: Double] {
        var found: [String: Double] = [:]
        try database.rows("SELECT asset, version FROM photo") { found[CatalogDatabase.text($0, 0)] = CatalogDatabase.number($0, 1) }
        return found
    }

    public func keep(_ readout: PhotoReadout, for mark: PhotoMark) throws {
        try database.transaction {
            try database.run("DELETE FROM scene WHERE asset = ?", [.text(mark.asset)])
            try database.run(
                "INSERT INTO photo (asset, version, text, folded) VALUES (?, ?, ?, ?) ON CONFLICT (asset) DO UPDATE SET version = excluded.version, text = excluded.text, folded = excluded.folded",
                [.text(mark.asset), .number(mark.version), .text(readout.text), .text(PhotoSearch.folded(readout.text))]
            )
            for (name, confidence) in readout.scenes {
                try database.run("INSERT INTO scene (name, asset, confidence) VALUES (?, ?, ?)", [.text(name), .text(mark.asset), .number(confidence)])
            }
        }
    }

    public func forget(_ assets: [String]) throws {
        for start in stride(from: 0, to: assets.count, by: CatalogDatabase.changesAtOnce) {
            try database.transaction {
                for asset in assets[start ..< min(start + CatalogDatabase.changesAtOnce, assets.count)] {
                    try database.run("DELETE FROM scene WHERE asset = ?", [.text(asset)])
                    try database.run("DELETE FROM photo WHERE asset = ?", [.text(asset)])
                }
            }
        }
    }

    public func text(of asset: String) throws -> String? {
        var found: String?
        try database.rows("SELECT text FROM photo WHERE asset = ?", [.text(asset)]) { found = CatalogDatabase.text($0, 0) }
        return found
    }

    public func matches(words: [String], scenes: [String]) throws -> [String: PhotoMatch] {
        var found: [String: PhotoMatch] = [:]
        var sought = Set<String>()
        for word in words {
            let folded = PhotoSearch.folded(word)
            guard !folded.isEmpty, sought.insert(folded).inserted else { continue }
            try database.rows("SELECT asset FROM photo WHERE instr(folded, ?) > 0", [.text(folded)]) {
                found[CatalogDatabase.text($0, 0), default: PhotoMatch()].words.append(word)
            }
        }
        for scene in Set(scenes) {
            try database.rows("SELECT asset, confidence FROM scene WHERE name = ?", [.text(scene)]) {
                found[CatalogDatabase.text($0, 0), default: PhotoMatch()].scenes[scene] = CatalogDatabase.number($0, 1)
            }
        }
        return found
    }

    public func readBackTo() throws -> Date? {
        var found: Date?
        try database.rows("SELECT read_back_to FROM progress WHERE id = 1") { found = Date(timeIntervalSince1970: CatalogDatabase.number($0, 0)) }
        return found
    }

    public func reached(_ taken: Date) throws {
        try database.run(
            "INSERT INTO progress (id, read_back_to) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET read_back_to = min(read_back_to, excluded.read_back_to)",
            [.number(taken.timeIntervalSince1970)]
        )
    }
}
#endif
