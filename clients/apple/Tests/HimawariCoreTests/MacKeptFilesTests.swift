import Foundation
import Testing
@testable import HimawariCore

@Suite struct MacKeptFilesTests {
    let folder: URL
    let kept: MacKeptFiles

    init() throws {
        folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        kept = MacKeptFiles(folder: folder.appendingPathComponent("kept"))
    }

    func file(_ text: String) throws -> URL {
        let file = folder.appendingPathComponent("a.txt")
        try Data(text.utf8).write(to: file)
        return file
    }

    @Test func puttingBackMakesTheFileExactlyWhatItWas() throws {
        let file = try file("before")
        let id = try kept.keep(file, at: Date())
        try Data("after".utf8).write(to: file)
        try kept.finish(id)
        try kept.putBack(id)
        #expect(try Data(contentsOf: file) == Data("before".utf8))
        #expect(try FileManager.default.contentsOfDirectory(atPath: folder.path).sorted() == ["a.txt", "kept"])
        try kept.putBack(id)
        try kept.forget(id)
        #expect(throws: MacKeptFileProblem.notKept) { try kept.putBack(id) }
    }

    @Test func whatTheOwnerWroteAfterwardsIsNotOverwritten() throws {
        let file = try file("before")
        let id = try kept.keep(file, at: Date())
        try Data("after".utf8).write(to: file)
        #expect(throws: MacKeptFileProblem.notFinished) { try kept.putBack(id) }
        try kept.finish(id)
        try Data("the owner's own words".utf8).write(to: file)
        #expect(throws: MacKeptFileProblem.changedSince) { try kept.putBack(id) }
        #expect(try Data(contentsOf: file) == Data("the owner's own words".utf8))
    }

    @Test func aDocumentThatIsAFolderComesBackWhole() throws {
        let document = folder.appendingPathComponent("b.rtfd")
        try FileManager.default.createDirectory(at: document, withIntermediateDirectories: true)
        try Data("one".utf8).write(to: document.appendingPathComponent("TXT.rtf"))
        let id = try kept.keep(document, at: Date())
        try Data("two".utf8).write(to: document.appendingPathComponent("TXT.rtf"))
        try Data("new".utf8).write(to: document.appendingPathComponent("picture.png"))
        try kept.finish(id)
        try kept.putBack(id)
        #expect(try FileManager.default.contentsOfDirectory(atPath: document.path) == ["TXT.rtf"])
        #expect(try Data(contentsOf: document.appendingPathComponent("TXT.rtf")) == Data("one".utf8))
    }

    @Test func aLinkKeepsWhatItPointsAt() throws {
        let file = try file("before")
        let link = folder.appendingPathComponent("link.txt")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: file)
        let id = try kept.keep(link, at: Date())
        try Data("after".utf8).write(to: file)
        try kept.finish(id)
        try kept.putBack(id)
        #expect(try Data(contentsOf: file) == Data("before".utf8))
        #expect(try FileManager.default.destinationOfSymbolicLink(atPath: link.path) == file.path)
    }

    @Test func aFileThatDidNotChangeLeavesNoCopyBehind() throws {
        let id = try kept.keep(try file("same"), at: Date())
        #expect(try !kept.finish(id))
        #expect(throws: MacKeptFileProblem.notKept) { try kept.putBack(id) }
        #expect(try FileManager.default.contentsOfDirectory(atPath: folder.appendingPathComponent("kept").path).isEmpty)
    }

    @Test func aFileThatIsNotThereIsNotKept() {
        #expect(throws: MacKeptFileProblem.notAFile) { _ = try kept.keep(folder.appendingPathComponent("none"), at: Date()) }
    }

    @Test func onlyCopiesKeptBeforeTheGivenDayAreForgotten() throws {
        let file = try file("before")
        let old = try kept.keep(file, at: Date(timeIntervalSince1970: 1000))
        let fresh = try kept.keep(file, at: Date(timeIntervalSince1970: 3000))
        try Data("after".utf8).write(to: file)
        try kept.finish(old)
        try kept.finish(fresh)
        kept.forgetKept(before: Date(timeIntervalSince1970: 2000))
        #expect(throws: MacKeptFileProblem.notKept) { try kept.putBack(old) }
        try kept.putBack(fresh)
        #expect(try Data(contentsOf: file) == Data("before".utf8))
    }
}
