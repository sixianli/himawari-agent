#if canImport(PDFKit) && canImport(Vision)
import Foundation
import HimawariCore

public extension FolderDoor {
    static let chosen = FolderDoor { bookmark in
        var stale = false
        let folder = try URL(resolvingBookmarkData: bookmark, options: [], relativeTo: nil, bookmarkDataIsStale: &stale)
        let entered = folder.startAccessingSecurityScopedResource()
        return Opened(root: folder, renewed: stale ? try? folder.bookmarkData() : nil) {
            if entered { folder.stopAccessingSecurityScopedResource() }
        }
    }
}

public enum PhoneFiles {
    public static let shared: FolderFiles? = (try? FileLocalStore.applicationSupportDirectory(named: FileLocalStore.deviceName)).map { directory in
        FolderFiles(directory: directory, door: .chosen, reader: DocumentReader())
    }

    public static func aside<Value: Sendable>(_ work: @escaping @Sendable () throws -> Value) async throws -> Value {
        try await withCheckedThrowingContinuation { done in
            DispatchQueue.global(qos: .userInitiated).async { done.resume(with: Result(catching: work)) }
        }
    }
}

#if os(iOS)
public struct PhoneFolderKeeper: PhoneFolderKeeping {
    private let files: FolderFiles

    public init(files: FolderFiles) {
        self.files = files
    }

    public func chosen() async throws -> ChosenFolders {
        try await PhoneFiles.aside { try files.book.read() }
    }

    public func choose(_ folder: URL, named: @escaping @Sendable (ChosenFolder.Place) -> String) async throws {
        try await PhoneFiles.aside {
            let entered = folder.startAccessingSecurityScopedResource()
            defer { if entered { folder.stopAccessingSecurityScopedResource() } }
            let name = try? folder.resourceValues(forKeys: [.localizedNameKey]).localizedName
            let place = ChosenFolder.Place(folder: folder.lastPathComponent, shownAs: name)
            try files.add(ChosenFolder(name: named(place), bookmark: folder.bookmarkData(), isCloudDrive: place == .wholeCloudDrive))
        }
        FileReadingTask.schedule()
    }

    public func drop(_ folderId: String) async throws {
        try await PhoneFiles.aside { try files.remove(folderId) }
        FileReadingTask.schedule()
    }

    public func setCanChange(_ canChange: Bool, of folderId: String) async throws {
        try await PhoneFiles.aside { try files.setCanChange(canChange, folderId: folderId) }
    }

    public func turn(on: Bool) async throws {
        try await PhoneFiles.aside { try files.setOn(on) }
        FileReadingTask.schedule()
    }
}
#endif
#endif
