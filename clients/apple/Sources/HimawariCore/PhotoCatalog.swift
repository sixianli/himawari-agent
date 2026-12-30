#if canImport(SQLite3)
import Foundation
import SQLite3

public enum PhotoCatalogError: Error, Equatable {
    case database(String)
}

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
    static let waitMilliseconds: Int32 = 5000
    static let changesAtOnce = 500
    private static let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

    private let handle: OpaquePointer

    public static func location(under directory: URL) -> URL {
        directory.appendingPathComponent("photo-catalog.sqlite")
    }

    public static func exists(at file: URL) -> Bool {
        FileManager.default.fileExists(atPath: file.path)
    }

    public static func remove(at file: URL) {
        for suffix in ["", "-journal"] {
            try? FileManager.default.removeItem(atPath: file.path + suffix)
        }
    }

    public static func existing(at file: URL) throws -> PhotoCatalog? {
        exists(at: file) ? try PhotoCatalog(file: file, creating: false) : nil
    }

    public convenience init(creatingAt file: URL) throws {
        try self.init(file: file, creating: true)
    }

    private init(file: URL, creating: Bool) throws {
        var opened: OpaquePointer?
        let flags = SQLITE_OPEN_READWRITE | (creating ? SQLITE_OPEN_CREATE : 0)
        guard sqlite3_open_v2(file.path, &opened, flags, nil) == SQLITE_OK, let opened else {
            let message = opened.map { String(cString: sqlite3_errmsg($0)) } ?? "open"
            sqlite3_close(opened)
            throw PhotoCatalogError.database(message)
        }
        handle = opened
        sqlite3_busy_timeout(handle, Self.waitMilliseconds)
        #if os(iOS)
        try? FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: file.path)
        #endif
        guard try number("PRAGMA user_version") != Self.schema else { return }
        try transaction {
            guard try number("PRAGMA user_version") != Self.schema else { return }
            for table in ["photo", "scene", "progress"] { try run("DROP TABLE IF EXISTS \(table)") }
            try run("CREATE TABLE photo (asset TEXT PRIMARY KEY, version REAL NOT NULL, text TEXT NOT NULL, folded TEXT NOT NULL) WITHOUT ROWID")
            try run("CREATE TABLE scene (name TEXT NOT NULL, asset TEXT NOT NULL, confidence REAL NOT NULL, PRIMARY KEY (name, asset)) WITHOUT ROWID")
            try run("CREATE INDEX scene_by_asset ON scene (asset)")
            try run("CREATE TABLE progress (id INTEGER PRIMARY KEY CHECK (id = 1), read_back_to REAL NOT NULL)")
            try run("PRAGMA user_version = \(Self.schema)")
        }
    }

    deinit {
        sqlite3_close(handle)
    }

    public func versions() throws -> [String: Double] {
        var found: [String: Double] = [:]
        try rows("SELECT asset, version FROM photo") { found[Self.text($0, 0)] = sqlite3_column_double($0, 1) }
        return found
    }

    public func keep(_ readout: PhotoReadout, for mark: PhotoMark) throws {
        try transaction {
            try run("DELETE FROM scene WHERE asset = ?", [.text(mark.asset)])
            try run(
                "INSERT INTO photo (asset, version, text, folded) VALUES (?, ?, ?, ?) ON CONFLICT (asset) DO UPDATE SET version = excluded.version, text = excluded.text, folded = excluded.folded",
                [.text(mark.asset), .number(mark.version), .text(readout.text), .text(PhotoSearch.folded(readout.text))]
            )
            for (name, confidence) in readout.scenes {
                try run("INSERT INTO scene (name, asset, confidence) VALUES (?, ?, ?)", [.text(name), .text(mark.asset), .number(confidence)])
            }
        }
    }

    public func forget(_ assets: [String]) throws {
        for start in stride(from: 0, to: assets.count, by: Self.changesAtOnce) {
            try transaction {
                for asset in assets[start ..< min(start + Self.changesAtOnce, assets.count)] {
                    try run("DELETE FROM scene WHERE asset = ?", [.text(asset)])
                    try run("DELETE FROM photo WHERE asset = ?", [.text(asset)])
                }
            }
        }
    }

    public func text(of asset: String) throws -> String? {
        var found: String?
        try rows("SELECT text FROM photo WHERE asset = ?", [.text(asset)]) { found = Self.text($0, 0) }
        return found
    }

    public func matches(words: [String], scenes: [String]) throws -> [String: PhotoMatch] {
        var found: [String: PhotoMatch] = [:]
        var sought = Set<String>()
        for word in words {
            let folded = PhotoSearch.folded(word)
            guard !folded.isEmpty, sought.insert(folded).inserted else { continue }
            try rows("SELECT asset FROM photo WHERE instr(folded, ?) > 0", [.text(folded)]) {
                found[Self.text($0, 0), default: PhotoMatch()].words.append(word)
            }
        }
        for scene in Set(scenes) {
            try rows("SELECT asset, confidence FROM scene WHERE name = ?", [.text(scene)]) {
                found[Self.text($0, 0), default: PhotoMatch()].scenes[scene] = sqlite3_column_double($0, 1)
            }
        }
        return found
    }

    public func readBackTo() throws -> Date? {
        var found: Date?
        try rows("SELECT read_back_to FROM progress WHERE id = 1") { found = Date(timeIntervalSince1970: sqlite3_column_double($0, 0)) }
        return found
    }

    public func reached(_ taken: Date) throws {
        try run(
            "INSERT INTO progress (id, read_back_to) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET read_back_to = min(read_back_to, excluded.read_back_to)",
            [.number(taken.timeIntervalSince1970)]
        )
    }

    private enum Value {
        case text(String)
        case number(Double)
    }

    private func number(_ sql: String) throws -> Int {
        var found = 0
        try rows(sql) { found = Int(sqlite3_column_int64($0, 0)) }
        return found
    }

    private func transaction(_ work: () throws -> Void) throws {
        try run("BEGIN IMMEDIATE")
        do {
            try work()
            try run("COMMIT")
        } catch {
            try? run("ROLLBACK")
            throw error
        }
    }

    private func run(_ sql: String, _ values: [Value] = []) throws {
        try rows(sql, values) { _ in }
    }

    private func rows(_ sql: String, _ values: [Value] = [], each: (OpaquePointer) -> Void) throws {
        var prepared: OpaquePointer?
        guard sqlite3_prepare_v2(handle, sql, -1, &prepared, nil) == SQLITE_OK, let statement = prepared else { throw failure() }
        defer { sqlite3_finalize(statement) }
        for (index, value) in values.enumerated() {
            let bound = switch value {
            case let .text(text): sqlite3_bind_text(statement, Int32(index + 1), text, -1, Self.transient)
            case let .number(number): sqlite3_bind_double(statement, Int32(index + 1), number)
            }
            guard bound == SQLITE_OK else { throw failure() }
        }
        while true {
            switch sqlite3_step(statement) {
            case SQLITE_ROW: each(statement)
            case SQLITE_DONE: return
            default: throw failure()
            }
        }
    }

    private func failure() -> PhotoCatalogError {
        .database(String(cString: sqlite3_errmsg(handle)))
    }

    private static func text(_ statement: OpaquePointer, _ column: Int32) -> String {
        sqlite3_column_text(statement, column).map { String(cString: $0) } ?? ""
    }
}
#endif
