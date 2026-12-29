#if canImport(SQLite3)
import Foundation
import SQLite3

public enum CatalogError: Error, Equatable {
    case database(String)
}

final class CatalogDatabase {
    static let waitMilliseconds: Int32 = 5000
    static let changesAtOnce = 500
    private static let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

    private let handle: OpaquePointer

    static func exists(at file: URL) -> Bool {
        FileManager.default.fileExists(atPath: file.path)
    }

    static func remove(at file: URL) {
        for suffix in ["", "-journal"] {
            try? FileManager.default.removeItem(atPath: file.path + suffix)
        }
    }

    init(file: URL, creating: Bool, schema: Int, tables: [String], build: [String]) throws {
        var opened: OpaquePointer?
        let flags = SQLITE_OPEN_READWRITE | (creating ? SQLITE_OPEN_CREATE : 0)
        guard sqlite3_open_v2(file.path, &opened, flags, nil) == SQLITE_OK, let opened else {
            let message = opened.map { String(cString: sqlite3_errmsg($0)) } ?? "open"
            sqlite3_close(opened)
            throw CatalogError.database(message)
        }
        handle = opened
        sqlite3_busy_timeout(handle, Self.waitMilliseconds)
        #if os(iOS)
        try? FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: file.path)
        #endif
        guard try number("PRAGMA user_version") != schema else { return }
        try transaction {
            guard try number("PRAGMA user_version") != schema else { return }
            for table in tables { try run("DROP TABLE IF EXISTS \(table)") }
            for statement in build { try run(statement) }
            try run("PRAGMA user_version = \(schema)")
        }
    }

    deinit {
        sqlite3_close(handle)
    }

    enum Value {
        case text(String)
        case number(Double)
    }

    func number(_ sql: String) throws -> Int {
        var found = 0
        try rows(sql) { found = Int(sqlite3_column_int64($0, 0)) }
        return found
    }

    func transaction(_ work: () throws -> Void) throws {
        try run("BEGIN IMMEDIATE")
        do {
            try work()
            try run("COMMIT")
        } catch {
            try? run("ROLLBACK")
            throw error
        }
    }

    func run(_ sql: String, _ values: [Value] = []) throws {
        try rows(sql, values) { _ in }
    }

    func rows(_ sql: String, _ values: [Value] = [], each: (OpaquePointer) -> Void) throws {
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

    private func failure() -> CatalogError {
        .database(String(cString: sqlite3_errmsg(handle)))
    }

    static func text(_ statement: OpaquePointer, _ column: Int32) -> String {
        sqlite3_column_text(statement, column).map { String(cString: $0) } ?? ""
    }

    static func number(_ statement: OpaquePointer, _ column: Int32) -> Double {
        sqlite3_column_double(statement, column)
    }
}
#endif
