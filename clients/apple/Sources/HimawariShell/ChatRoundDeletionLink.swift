import HimawariChat
import HimawariCore
import HimawariManage
import SwiftUI

enum ChatRoundDeletionLink {
    static func make(client: ChatDeletionClient) -> ChatRoundDeletion {
        ChatRoundDeletion(
            sheet: { pick, chooseMore, close, deleted in
                AnyView(ChatDeletionSheet(client: client, pick: pick, chooseMore: chooseMore, close: close, deleted: deleted))
            },
            putBack: { deletionId in try await client.restore(deletionId) }
        )
    }
}
