#if os(macOS) || os(Linux)
import Foundation

public enum MacKeptFileProblem: Error, Sendable, Equatable {
    case notAFile
    case notKept
    case notFinished
    case changedSince
}

public struct MacKeptFiles: Sendable {
    private struct Record: Codable {
        let path: String
        let keptAt: Date
    }

    private enum Part: String {
        case before
        case after
    }

    private let folder: URL

    public init(folder: URL) {
        self.folder = folder
    }

    public func keep(_ file: URL, at now: Date) throws -> UUID {
        guard file.isFileURL, FileManager.default.fileExists(atPath: file.path) else { throw MacKeptFileProblem.notAFile }
        let id = UUID()
        let place = place(id)
        try FileManager.default.createDirectory(at: place, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        do {
            let real = PathPolicy.realPath(file.path)
            try FileManager.default.copyItem(at: URL(fileURLWithPath: real), to: part(.before, of: id))
            try JSONEncoder().encode(Record(path: real, keptAt: now)).write(to: record(id), options: .atomic)
        } catch {
            try? FileManager.default.removeItem(at: place)
            throw error
        }
        return id
    }

    @discardableResult
    public func finish(_ id: UUID) throws -> Bool {
        let record = try read(id)
        guard !FileManager.default.contentsEqual(atPath: record.path, andPath: part(.before, of: id).path) else {
            try forget(id)
            return false
        }
        let after = part(.after, of: id)
        let fresh = place(id).appendingPathComponent(UUID().uuidString)
        try FileManager.default.copyItem(at: URL(fileURLWithPath: record.path), to: fresh)
        if FileManager.default.fileExists(atPath: after.path) { try FileManager.default.removeItem(at: after) }
        try FileManager.default.moveItem(at: fresh, to: after)
        return true
    }

    public func putBack(_ id: UUID) throws {
        let record = try read(id)
        let after = part(.after, of: id)
        guard FileManager.default.fileExists(atPath: after.path) else { throw MacKeptFileProblem.notFinished }
        let before = part(.before, of: id)
        if FileManager.default.contentsEqual(atPath: record.path, andPath: before.path) { return }
        guard FileManager.default.contentsEqual(atPath: record.path, andPath: after.path) else { throw MacKeptFileProblem.changedSince }
        let original = URL(fileURLWithPath: record.path)
        let fresh = original.deletingLastPathComponent().appendingPathComponent(".\(UUID().uuidString)")
        do {
            try FileManager.default.copyItem(at: before, to: fresh)
            try Self.swap(original, for: fresh)
        } catch {
            try? FileManager.default.removeItem(at: fresh)
            throw error
        }
    }

    public func forget(_ id: UUID) throws {
        _ = try read(id)
        try FileManager.default.removeItem(at: place(id))
    }

    public func forgetKept(before date: Date) {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
        for id in names.compactMap(UUID.init(uuidString:)) {
            guard let record = try? read(id), record.keptAt < date else { continue }
            try? forget(id)
        }
    }

    private static func swap(_ original: URL, for fresh: URL) throws {
        if Foundation.rename(fresh.path, original.path) == 0 { return }
        let aside = original.deletingLastPathComponent().appendingPathComponent(".\(UUID().uuidString)")
        try FileManager.default.moveItem(at: original, to: aside)
        do {
            try FileManager.default.moveItem(at: fresh, to: original)
        } catch {
            try FileManager.default.moveItem(at: aside, to: original)
            throw error
        }
        try FileManager.default.removeItem(at: aside)
    }

    private func read(_ id: UUID) throws -> Record {
        guard let data = try? Data(contentsOf: record(id)) else { throw MacKeptFileProblem.notKept }
        return try JSONDecoder().decode(Record.self, from: data)
    }

    private func place(_ id: UUID) -> URL { folder.appendingPathComponent(id.uuidString, isDirectory: true) }
    private func record(_ id: UUID) -> URL { place(id).appendingPathComponent("record.json") }
    private func part(_ part: Part, of id: UUID) -> URL { place(id).appendingPathComponent(part.rawValue) }
}
#endif
