#if os(macOS)
import Foundation

struct MacAppPlacement: Equatable {
    let running: URL
    let source: URL
    let destination: URL

    static let quarantine = "com.apple.quarantine"

    static func needed(running: URL, original: URL?, applicationFolders: [URL]) -> MacAppPlacement? {
        let source = (original ?? running).standardizedFileURL.resolvingSymlinksInPath()
        let folders = applicationFolders.map { $0.standardizedFileURL.resolvingSymlinksInPath() }
        if folders.contains(where: { contains($0, source) }) { return nil }
        guard let folder = folders.first(where: canWrite) else { return nil }
        return MacAppPlacement(running: running, source: source, destination: folder.appending(path: source.lastPathComponent, directoryHint: .isDirectory))
    }

    static func forMainBundle() -> MacAppPlacement? {
        let running = Bundle.main.bundleURL
        let folders = FileManager.default.urls(for: .applicationDirectory, in: .localDomainMask)
            + FileManager.default.urls(for: .applicationDirectory, in: .userDomainMask)
        return needed(running: running, original: MacTranslocation.originalURL(of: running), applicationFolders: folders)
    }

    var sourceFolderName: String {
        FileManager.default.displayName(atPath: source.deletingLastPathComponent().path(percentEncoded: false))
    }

    func move() throws {
        let files = FileManager.default
        try files.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
        if files.fileExists(atPath: destination.path(percentEncoded: false)) {
            try discard(destination)
        }
        try files.copyItem(at: running, to: destination)
        try Self.clearQuarantine(destination)
        try? discard(source)
    }

    static func clearQuarantine(_ url: URL) throws {
        let paths = [url] + (FileManager.default.enumerator(at: url, includingPropertiesForKeys: nil)?.compactMap { $0 as? URL } ?? [])
        for path in paths {
            let result = path.withUnsafeFileSystemRepresentation { removexattr($0, quarantine, XATTR_NOFOLLOW) }
            if result != 0 && errno != ENOATTR && errno != ENOTSUP {
                throw CocoaError(.fileWriteNoPermission, userInfo: [NSURLErrorKey: path])
            }
        }
    }

    private func discard(_ url: URL) throws {
        do {
            try FileManager.default.trashItem(at: url, resultingItemURL: nil)
        } catch {
            try FileManager.default.removeItem(at: url)
        }
    }

    private static func contains(_ folder: URL, _ item: URL) -> Bool {
        let parent = folder.pathComponents
        let child = item.pathComponents
        return child.count > parent.count && Array(child.prefix(parent.count)) == parent
    }

    private static func canWrite(_ folder: URL) -> Bool {
        let files = FileManager.default
        var existing = folder
        while !files.fileExists(atPath: existing.path(percentEncoded: false)) {
            let parent = existing.deletingLastPathComponent()
            if parent == existing { return false }
            existing = parent
        }
        return files.isWritableFile(atPath: existing.path(percentEncoded: false))
    }
}

enum MacTranslocation {
    private typealias IsTranslocated = @convention(c) (CFURL, UnsafeMutablePointer<Bool>, UnsafeMutablePointer<Unmanaged<CFError>?>?) -> Bool
    private typealias OriginalPath = @convention(c) (CFURL, UnsafeMutablePointer<Unmanaged<CFError>?>?) -> Unmanaged<CFURL>?

    static func originalURL(of url: URL) -> URL? {
        guard let security = dlopen("/System/Library/Frameworks/Security.framework/Security", RTLD_LAZY) else { return nil }
        defer { dlclose(security) }
        guard let isSymbol = dlsym(security, "SecTranslocateIsTranslocatedURL"),
              let originalSymbol = dlsym(security, "SecTranslocateCreateOriginalPathForURL") else { return nil }
        let isTranslocated = unsafeBitCast(isSymbol, to: IsTranslocated.self)
        let original = unsafeBitCast(originalSymbol, to: OriginalPath.self)
        var translocated = false
        guard isTranslocated(url as CFURL, &translocated, nil), translocated,
              let result = original(url as CFURL, nil) else { return nil }
        return result.takeRetainedValue() as URL
    }
}
#endif
