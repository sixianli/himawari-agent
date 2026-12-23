import Foundation
import HimawariCore
import Testing
@testable import HimawariChat

@MainActor
struct FileChangeNoteTests {
    private func file(_ id: String, version: Int) -> MessageFile {
        MessageFile(fileId: id, name: "\(id).html", kind: .web, mediaType: "text/html", sizeBytes: 10, version: version)
    }

    @Test func aRoundThatOnlyMadeNewFilesSaysItCreatedThem() {
        let title = FileChangeNote.title([file("wps-login-check", version: 1)])
        #expect(title == String(format: L.text("chat.fileNote.created"), locale: Locale.current, 1))
        #expect(FileChangeNote.kind(file("wps-login-check", version: 1)) == L.text("chat.fileNote.kind.created"))
    }

    @Test func aRoundThatChangedAnExistingFileSaysItChangedThemAll() {
        let files = [file("yard-defense", version: 2), file("levels", version: 1)]
        #expect(FileChangeNote.title(files) == String(format: L.text("chat.fileNote.changed"), locale: Locale.current, 2))
        #expect(FileChangeNote.kind(files[0]) == L.text("chat.fileNote.kind.modified"))
    }

    @Test func aSystemNoteFromTheServerKeepsItsRoleAndFiles() throws {
        let json = #"{"messageId":"message:files-said:run-1","sequence":3,"role":"system","contentRef":"files-said:run-1","status":"committed","committedAt":"2026-12-18T09:00:00Z","runId":"run-1","files":[{"fileId":"a-2","name":"yard-defense.html","kind":"web","mediaType":"text/html","sizeBytes":30,"version":2}]}"#
        let message = try JSONDecoder().decode(ThreadMessage.self, from: Data(json.utf8))
        #expect(message.role == .system)
        #expect(message.files.map(\.fileId) == ["a-2"])
    }
}
