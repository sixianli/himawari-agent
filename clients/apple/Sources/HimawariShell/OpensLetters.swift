import HimawariChat
import HimawariCore
import HimawariManage
import SwiftUI

struct OpensLetters: ViewModifier {
    let mailbox: MailboxStore?
    @State private var opened: Opened?

    private struct Opened: Identifiable {
        let mailIds: [String]
        var id: [String] { mailIds }
    }

    private var open: (@MainActor ([MessageLetter]) -> Void)? {
        guard mailbox != nil else { return nil }
        return { letters in opened = Opened(mailIds: letters.map(\.mailId)) }
    }

    func body(content: Content) -> some View {
        content
            .environment(\.chatOpensLetters, open)
            .sheet(item: $opened) { shown in
                if let mailbox { ReadLettersSheet(store: mailbox, mailIds: shown.mailIds) }
            }
    }
}
