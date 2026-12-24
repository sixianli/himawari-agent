#if os(macOS)
import AppKit
import Foundation
@testable import HimawariMacUI
import Testing

@MainActor
@Suite struct FolderDragSourceTests {
    @Test func theDraggedFolderIsTheInstalledOneAndNotACopy() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("extension-\(UUID().uuidString)/chrome-extension", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder.deletingLastPathComponent()) }
        let board = NSPasteboard(name: NSPasteboard.Name("himawari-drag-\(UUID().uuidString)"))
        defer { board.releaseGlobally() }

        board.clearContents()
        #expect(board.writeObjects([FolderDragView(folder: folder).carried]))

        let dropped = try #require(board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL])
        #expect(dropped.map(\.standardizedFileURL.path) == [folder.standardizedFileURL.path])
    }
}
#endif
