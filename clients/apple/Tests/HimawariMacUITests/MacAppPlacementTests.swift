#if os(macOS)
import Foundation
@testable import HimawariMacUI
import Testing

@Suite struct MacAppPlacementTests {
    private var root: URL

    init() throws {
        root = FileManager.default.temporaryDirectory.appending(path: "placement-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        root = root.resolvingSymlinksInPath()
    }

    private func folder(_ name: String) throws -> URL {
        let url = root.appending(path: name, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    private func app(in folder: URL) throws -> URL {
        let app = folder.appending(path: "Himawari.app", directoryHint: .isDirectory)
        let contents = app.appending(path: "Contents/MacOS", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: contents, withIntermediateDirectories: true)
        try Data("binary".utf8).write(to: contents.appending(path: "Himawari"))
        try Data("plist".utf8).write(to: app.appending(path: "Contents/Info.plist"))
        return app
    }

    private func quarantine(_ url: URL) throws {
        let value = Array("0081;00000000;Safari;".utf8)
        let result = url.withUnsafeFileSystemRepresentation { path in
            value.withUnsafeBytes { setxattr(path, MacAppPlacement.quarantine, $0.baseAddress, $0.count, 0, XATTR_NOFOLLOW) }
        }
        #expect(result == 0)
    }

    private func isQuarantined(_ url: URL) -> Bool {
        url.withUnsafeFileSystemRepresentation { getxattr($0, MacAppPlacement.quarantine, nil, 0, 0, XATTR_NOFOLLOW) } >= 0
    }

    @Test func anAppOpenedFromDownloadsIsOfferedAMoveIntoApplications() throws {
        let applications = try folder("Applications")
        let running = try app(in: folder("Downloads"))
        let placement = MacAppPlacement.needed(running: running, original: nil, applicationFolders: [applications])
        #expect(placement?.destination == applications.appending(path: "Himawari.app", directoryHint: .isDirectory))
        #expect(placement?.source == running.resolvingSymlinksInPath())
    }

    @Test func anAppAlreadyInApplicationsOrASubfolderOfItStaysPut() throws {
        let applications = try folder("Applications")
        #expect(MacAppPlacement.needed(running: try app(in: applications), original: nil, applicationFolders: [applications]) == nil)
        let utilities = try folder("Applications/Utilities")
        #expect(MacAppPlacement.needed(running: try app(in: utilities), original: nil, applicationFolders: [applications]) == nil)
    }

    @Test func aFolderWhoseNameOnlyStartsLikeApplicationsDoesNotCount() throws {
        let applications = try folder("Applications")
        let lookalike = try folder("Applications Old")
        #expect(MacAppPlacement.needed(running: try app(in: lookalike), original: nil, applicationFolders: [applications]) != nil)
    }

    @Test func aTranslocatedAppIsJudgedByWhereTheOwnerActuallyPutIt() throws {
        let applications = try folder("Applications")
        let translocated = try app(in: folder("AppTranslocation/ABCD/d"))
        let downloaded = try app(in: folder("Downloads"))
        let placement = MacAppPlacement.needed(running: translocated, original: downloaded, applicationFolders: [applications])
        #expect(placement?.running == translocated)
        #expect(placement?.source == downloaded.resolvingSymlinksInPath())
        #expect(MacAppPlacement.needed(running: translocated, original: applications.appending(path: "Himawari.app"), applicationFolders: [applications]) == nil)
    }

    @Test func whenTheSystemApplicationsFolderIsNotWritableTheUserOneIsUsed() throws {
        let locked = try folder("Locked/Applications")
        try FileManager.default.setAttributes([.posixPermissions: 0o555], ofItemAtPath: locked.path(percentEncoded: false))
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: locked.path(percentEncoded: false)) }
        let personal = root.appending(path: "Home/Applications", directoryHint: .isDirectory)
        let placement = MacAppPlacement.needed(running: try app(in: folder("Downloads")), original: nil, applicationFolders: [locked, personal])
        #expect(placement?.destination.deletingLastPathComponent().pathComponents == personal.resolvingSymlinksInPath().pathComponents)
    }

    @Test func movingCopiesTheAppWithoutQuarantineReplacesAnOldCopyAndRemovesTheDownload() throws {
        let applications = try folder("Applications")
        let old = try app(in: applications)
        try Data("old".utf8).write(to: old.appending(path: "Contents/MacOS/Himawari"))
        let running = try app(in: folder("Downloads"))
        try quarantine(running)
        try quarantine(running.appending(path: "Contents/MacOS/Himawari"))
        let placement = try #require(MacAppPlacement.needed(running: running, original: nil, applicationFolders: [applications]))
        try placement.move()
        let binary = placement.destination.appending(path: "Contents/MacOS/Himawari")
        #expect(try Data(contentsOf: binary) == Data("binary".utf8))
        #expect(!isQuarantined(placement.destination))
        #expect(!isQuarantined(binary))
        #expect(!FileManager.default.fileExists(atPath: running.path(percentEncoded: false)))
    }

    @Test func movingIntoAUserApplicationsFolderThatDoesNotExistYetCreatesIt() throws {
        let personal = root.appending(path: "Home/Applications", directoryHint: .isDirectory)
        let placement = try #require(MacAppPlacement.needed(running: try app(in: folder("Downloads")), original: nil, applicationFolders: [personal]))
        try placement.move()
        #expect(FileManager.default.fileExists(atPath: placement.destination.appending(path: "Contents/Info.plist").path(percentEncoded: false)))
    }
}
#endif
