import HimawariChat
import HimawariCore
import HimawariManage
import SwiftUI

@MainActor
enum ChatFileChangesLink {
    static func make(store: OwnerFilesStore, doneActions: DoneActionsStore? = nil) -> ChatFileChanges {
        let notePage: (@MainActor (MessageFile) -> AnyView)? = doneActions.map { doneActions in
            { @MainActor file in AnyView(NoteFileChangePage(files: store, doneActions: doneActions, fileId: file.fileId)) }
        }
        return ChatFileChanges(
            page: { file in AnyView(MessageFileChangesPage(store: store, fileId: file.fileId)) },
            notePage: notePage,
            undone: { file in doneActions?.undone(fileId: file.fileId) ?? false },
            loadUndone: { await doneActions?.loadOnce() }
        )
    }
}
