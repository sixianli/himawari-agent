import Foundation
import HimawariCore
import Testing
@testable import HimawariChat

@MainActor
struct FileChangeNoteTests {
    private func file(_ id: String, version: Int) -> MessageFile {
        MessageFile(fileId: id, name: "\(id).html", kind: .web, mediaType: "text/html", sizeBytes: 10, version: version)
    }

    @Test func oneFileIsNamedAndSeveralAreCounted() {
        let old = file("yard-defense", version: 2)
        let new = file("wps-login-check", version: 1)
        #expect(FileChangeNote.line([old]) { _ in false } == L.format("chat.fileNote.changed.one", old.name))
        #expect(FileChangeNote.line([new]) { _ in false } == L.format("chat.fileNote.created.one", new.name))
        #expect(FileChangeNote.line([old, new]) { _ in false } == L.format("chat.fileNote.changed.many", 2))
        #expect(FileChangeNote.line([new, file("levels", version: 1)]) { _ in false } == L.format("chat.fileNote.created.many", 2))
    }

    @Test func theLineSaysUndoneOnlyWhenEveryFileWasPutBack() {
        let files = [file("yard-defense", version: 2), file("levels", version: 2)]
        let said = L.format("chat.fileNote.changed.many", 2)
        #expect(FileChangeNote.line(files) { $0.fileId == "levels" } == said)
        #expect(FileChangeNote.line(files) { _ in true } == L.format("chat.fileNote.undoneLine", said))
    }

    @Test func aSystemNoteFromTheServerKeepsItsRoleAndFiles() throws {
        let json = #"{"messageId":"message:files-said:run-1","sequence":3,"role":"system","contentRef":"files-said:run-1","status":"committed","committedAt":"2026-12-18T09:00:00Z","runId":"run-1","files":[{"fileId":"a-2","name":"yard-defense.html","kind":"web","mediaType":"text/html","sizeBytes":30,"version":2}]}"#
        let message = try JSONDecoder().decode(ThreadMessage.self, from: Data(json.utf8))
        #expect(message.role == .system)
        #expect(message.files.map(\.fileId) == ["a-2"])
    }
}
