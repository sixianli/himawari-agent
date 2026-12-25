import HimawariCore
import SwiftUI

struct LettersLine: View {
    let letters: [MessageLetter]
    @Environment(\.chatOpensLetters) private var open

    var body: some View {
        NoticeLine(text: Self.summary(letters), open: action)
            .accessibilityIdentifier("chat.letters")
    }

    private var action: (@MainActor () -> Void)? {
        guard let open else { return nil }
        return { open(letters) }
    }

    static func summary(_ letters: [MessageLetter]) -> String {
        guard letters.count == 1 else { return L.format("chat.letters.many", letters.count) }
        return L.text(letters[0].sender == .owner ? "chat.letters.owner" : "chat.letters.one")
    }
}
