import Foundation

public enum KeptOnDevice {
    public static func folders() -> [URL] {
        #if os(iOS)
        return FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask) + [FileManager.default.temporaryDirectory]
        #else
        return [
            try? FileLocalStore.applicationSupportDirectory(named: FileLocalStore.deviceName),
            try? ChatFileShelf.applicationSupport().directory,
        ].compactMap { $0 }
        #endif
    }

    @discardableResult
    public static func empty(_ folders: [URL]) -> Bool {
        folders.reduce(true) { emptied, folder in
            children(of: folder).reduce(emptied) { emptied, child in
                let removed = isFolder(child) ? children(of: child).map(remove).allSatisfy { $0 } : remove(child)
                return removed && emptied
            }
        }
    }

    private static func children(of folder: URL) -> [URL] {
        (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.isDirectoryKey, .isSymbolicLinkKey])) ?? []
    }

    private static func isFolder(_ url: URL) -> Bool {
        let values = try? url.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
        return values?.isDirectory == true && values?.isSymbolicLink != true
    }

    private static func remove(_ url: URL) -> Bool {
        (try? FileManager.default.removeItem(at: url)) != nil
    }
}
