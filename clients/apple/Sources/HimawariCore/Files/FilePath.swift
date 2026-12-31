import Foundation

public struct FileAddress: Sendable, Equatable, Hashable {
    static let separator: Character = ":"

    public let folderId: String
    public let path: String

    public init(folderId: String, path: String) {
        self.folderId = folderId
        self.path = path.precomposedStringWithCanonicalMapping
    }

    public init?(_ id: String) {
        guard let cut = id.firstIndex(of: Self.separator) else { return nil }
        self.init(folderId: String(id[..<cut]), path: String(id[id.index(after: cut)...]))
        guard !folderId.isEmpty, let parts = FilePath.parts(path), !parts.isEmpty else { return nil }
    }

    public var id: String { "\(folderId)\(Self.separator)\(path)" }
    public var name: String { path.split(separator: "/").last.map(String.init) ?? path }
    public var place: String { path.split(separator: "/").dropLast().joined(separator: "/") }
}

public enum FilePath {
    public static func parts(_ path: String) -> [String]? {
        if path.isEmpty { return [] }
        let parts = path.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        return parts.allSatisfy(isPlain) ? parts : nil
    }

    public static func isPlain(_ name: String) -> Bool {
        !name.isEmpty && !name.hasPrefix(".") && !name.contains("/") && !name.contains("\0")
    }

    static func find(_ parts: [String], in root: URL) -> URL? {
        var place = root
        for part in parts {
            guard let next = child(part, of: place), !isLink(next) else { return nil }
            place = next
        }
        return place
    }

    static func reach(_ parts: [String], in root: URL) throws -> URL {
        var place = root
        for part in parts {
            if let next = child(part, of: place) {
                guard !isLink(next), isDirectory(next) else { throw CocoaError(.fileWriteInvalidFileName) }
                place = next
            } else {
                place = place.appendingPathComponent(part, isDirectory: true)
                try FileManager.default.createDirectory(at: place, withIntermediateDirectories: false)
            }
        }
        return place
    }

    private static func child(_ name: String, of place: URL) -> URL? {
        let direct = place.appendingPathComponent(name)
        if (try? FileManager.default.attributesOfItem(atPath: direct.path)) != nil { return direct }
        let names = (try? FileManager.default.contentsOfDirectory(atPath: place.path)) ?? []
        return names.first { FolderListing.shownName($0) == name }.map { place.appendingPathComponent(FolderListing.shownName($0)) }
    }

    private static func isLink(_ url: URL) -> Bool {
        (try? FileManager.default.attributesOfItem(atPath: url.path)[.type] as? FileAttributeType) == .typeSymbolicLink
    }

    private static func isDirectory(_ url: URL) -> Bool {
        (try? FileManager.default.attributesOfItem(atPath: url.path)[.type] as? FileAttributeType) == .typeDirectory
    }
}
