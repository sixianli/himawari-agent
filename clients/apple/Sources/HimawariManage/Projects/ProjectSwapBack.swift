import HimawariCore
import HimawariDesign
import SwiftUI

public struct ProjectSwapBack: View {
    let store: ProjectsStore
    let messageId: String
    let say: @MainActor (_ words: String) -> Void
    @State private var said = false

    public init(store: ProjectsStore, messageId: String, say: @escaping @MainActor (_ words: String) -> Void) {
        self.store = store
        self.messageId = messageId
        self.say = say
    }

    private var before: [String] { store.replacedWords(toldIn: messageId) }

    public var body: some View {
        if !before.isEmpty, !said {
            Button {
                said = true
                say(M.projectSwapBackWords(before))
            } label: {
                Text(M.projectSwapBack)
                    .hmType(DesignTokens.TypeScale.option)
                    .foregroundStyle(Color.hmText)
            }
            .buttonStyle(DashedOptionStyle())
            .accessibilityHint(before.joined(separator: "\n"))
            .accessibilityIdentifier("project.swapBack")
        }
    }
}
