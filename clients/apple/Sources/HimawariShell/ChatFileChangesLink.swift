import HimawariChat
import HimawariCore
import HimawariManage
import SwiftUI

@MainActor
enum ChatFileChangesLink {
    static func make(store: OwnerFilesStore) -> ChatFileChanges {
        ChatFileChanges(
            counts: { file in
                guard let diff = await store.changeCounts(ofFileId: file.fileId) else { return nil }
                return diff.kind == .lines ? FileChangeCounts(added: diff.added, removed: diff.removed) : FileChangeCounts(added: nil, removed: nil)
            },
            page: { file in AnyView(MessageFileChangesPage(store: store, fileId: file.fileId)) }
        )
    }
}
