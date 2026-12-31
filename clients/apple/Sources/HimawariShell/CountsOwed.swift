import HimawariChat
import HimawariManage
import SwiftUI

struct CountsOwed: ViewModifier {
    let model: AppModel
    let chat: ChatStore
    let threadId: String
    let covered: Bool
    let hasButton: Bool
    @State private var owed: OwedStore?
    @Environment(\.scenePhase) private var scenePhase

    private struct Reading: Equatable {
        let wanted: Bool
        let latest: String?
    }

    func body(content: Content) -> some View {
        let reading = Reading(wanted: hasButton && !covered && scenePhase == .active, latest: hasButton ? chat.messages(in: threadId).last?.messageId : nil)
        content
            .environment(\.chatOwedReady, owed?.answerable.count ?? 0)
            .task(id: reading) {
                guard reading.wanted else { return }
                let store = owed ?? OwedStore(api: model.api, confirmKey: model.confirmKey)
                owed = store
                await store.load()
            }
    }
}
