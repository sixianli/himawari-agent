import Foundation

public struct ListedFile: Sendable, Equatable {
    public let address: FileAddress
    public let url: URL
    public let bytes: Int
    public let changed: Date
    public let isPackage: Bool
    public let isDownloaded: Bool

    public var version: String { FileVersion.text(changed: changed, bytes: bytes) }
}

public enum FileVersion {
    static func text(changed: Date, bytes: Int) -> String {
        "\(Int64((changed.timeIntervalSince1970 * 1000).rounded(.down)))-\(bytes)"
    }

    static func of(_ url: URL) -> String? {
        guard let facts = try? FileManager.default.attributesOfItem(atPath: url.path),
              let changed = facts[.modificationDate] as? Date, let bytes = (facts[.size] as? NSNumber)?.intValue else { return nil }
        return text(changed: changed, bytes: bytes)
    }
}

public struct FolderListing: Sendable {
    static let placeholderSuffix = ".icloud"
    static let datalessFlag: UInt32 = 0x4000_0000

    public let files: [ListedFile]
    public let isComplete: Bool

    static func shownName(_ name: String) -> String {
        guard name.hasPrefix("."), name.hasSuffix(placeholderSuffix), name.count > placeholderSuffix.count + 1 else { return name }
        return String(name.dropFirst().dropLast(placeholderSuffix.count))
    }

    public static func read(_ folderId: String, root: URL, until deadline: ContinuousClock.Instant) throws -> FolderListing {
        var files: [ListedFile] = []
        var isComplete = true
        var waiting: [(url: URL, path: [String])] = [(root, [])]
        var isRoot = true
        while !waiting.isEmpty {
            guard ContinuousClock.now < deadline, !Task.isCancelled else { return FolderListing(files: files, isComplete: false) }
            let place = waiting.removeFirst()
            let children: [URL]
            do {
                children = try FileManager.default.contentsOfDirectory(at: place.url, includingPropertiesForKeys: Array(Self.keys))
            } catch {
                if isRoot { throw error }
                isComplete = false
                continue
            }
            isRoot = false
            for child in children {
                let name = shownName(child.lastPathComponent)
                guard FilePath.isPlain(name) else { continue }
                guard let facts = try? child.resourceValues(forKeys: Self.keys), facts.isSymbolicLink != true else { continue }
                let path = place.path + [name]
                if facts.isDirectory == true, facts.isPackage != true {
                    waiting.append((child, path))
                    continue
                }
                let isPlaceholder = name != child.lastPathComponent
                files.append(ListedFile(
                    address: FileAddress(folderId: folderId, path: path.joined(separator: "/")),
                    url: isPlaceholder ? place.url.appendingPathComponent(name) : child,
                    bytes: isPlaceholder ? 0 : facts.fileSize ?? 0,
                    changed: facts.contentModificationDate ?? .distantPast,
                    isPackage: facts.isPackage == true,
                    isDownloaded: !isPlaceholder && isHere(child, facts)
                ))
            }
        }
        return FolderListing(files: files, isComplete: isComplete)
    }

    #if canImport(Darwin)
    private static let keys: Set<URLResourceKey> = [
        .isDirectoryKey, .isPackageKey, .isSymbolicLinkKey, .fileSizeKey, .contentModificationDateKey, .ubiquitousItemDownloadingStatusKey,
    ]

    private static func isHere(_ url: URL, _ facts: URLResourceValues) -> Bool {
        if let status = facts.ubiquitousItemDownloadingStatus, status == .notDownloaded { return false }
        var found = stat()
        guard lstat(url.path, &found) == 0 else { return true }
        return found.st_flags & datalessFlag == 0
    }
    #else
    private static let keys: Set<URLResourceKey> = [
        .isDirectoryKey, .isSymbolicLinkKey, .fileSizeKey, .contentModificationDateKey,
    ]

    private static func isHere(_ url: URL, _ facts: URLResourceValues) -> Bool { true }
    #endif
}
