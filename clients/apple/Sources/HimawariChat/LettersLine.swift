import HimawariCore
import HimawariDesign
import SwiftUI

struct LettersLine: View {
    let letters: [MessageLetter]
    @Environment(\.chatOpensLetters) private var open

    var body: some View {
        Button { open?(letters) } label: {
            Text(Self.summary(letters) + L.text("chat.memory.dot") + L.text("chat.memory.view"))
                .hmType(DesignTokens.TypeScale.caption)
                .foregroundStyle(Color.hmMuted)
                .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.minTapTarget, alignment: .leading)
                .contentShape(Rectangle())
        }
        .disabled(open == nil)
        .accessibilityLabel(Self.summary(letters))
        .accessibilityHint(L.text("chat.memory.view"))
        .accessibilityIdentifier("chat.letters")
    }

    static func summary(_ letters: [MessageLetter]) -> String {
        guard letters.count == 1 else { return L.format("chat.letters.many", letters.count) }
        return L.text(letters[0].sender == .owner ? "chat.letters.owner" : "chat.letters.one")
    }
}
