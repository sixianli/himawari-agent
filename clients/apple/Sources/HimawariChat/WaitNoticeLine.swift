import HimawariCore
import HimawariDesign
import SwiftUI

struct WaitNoticeLine: View {
    let notices: [WaitNotice]
    @Environment(\.chatOpensOwed) private var open

    var body: some View {
        NoticeLine(text: Self.summary(notices), open: action)
            .accessibilityIdentifier("chat-wait-notice")
    }

    private var action: (@MainActor () -> Void)? {
        guard let open else { return nil }
        return { open([]) }
    }

    static func summary(_ notices: [WaitNotice]) -> String {
        var tools: [String] = []
        for notice in notices where !tools.contains(notice.tool) { tools.append(notice.tool) }
        return L.format("chat.wait.tool", tools.joined(separator: L.text("chat.owed.separator")))
    }
}
