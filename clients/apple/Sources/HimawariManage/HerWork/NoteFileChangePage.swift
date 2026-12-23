import HimawariCore
import HimawariDesign
import SwiftUI

public extension DoneActionsStore {
    convenience init(api: DeviceAPI, confirmKey: DeviceKeySigner) {
        self.init(gateway: ManageGateway(transport: SignedDeviceTransport(http: api.http, confirmKey: confirmKey)))
    }

    func fileEntry(fileId: String) -> DoneAction? {
        entries.first { $0.file?.fileId == fileId && $0.file?.change != .deleted }
    }

    func undone(fileId: String) -> Bool {
        guard let entry = fileEntry(fileId: fileId) else { return false }
        return entry.undo == .undone || entry.undoneAt != nil
    }
}

public struct NoteFileChangePage: View {
    let files: OwnerFilesStore
    let doneActions: DoneActionsStore
    let fileId: String

    public init(files: OwnerFilesStore, doneActions: DoneActionsStore, fileId: String) {
        self.files = files
        self.doneActions = doneActions
        self.fileId = fileId
    }

    public var body: some View {
        MessageFileChangesPage(store: files, fileId: fileId)
            .safeAreaInset(edge: .bottom) {
                if let entry = doneActions.fileEntry(fileId: fileId) {
                    DoneActionUndoBar(store: doneActions, entry: entry, hint: entry.file?.change == .created ? M.noteUndoCreated : M.noteUndoModified).pinnedBar("note-file.undo")
                }
            }
            .task(id: fileId) {
                if doneActions.fileEntry(fileId: fileId) == nil { await doneActions.load() }
            }
            .alert(M.doneActionChangeFailed, isPresented: Binding(get: { doneActions.failedChange }, set: { doneActions.failedChange = $0 })) {}
    }
}
