import HimawariCore
import SwiftUI

public struct PhoneLine: View {
    private let turn: PhoneTurn
    private let speaker: String

    public init(turn: PhoneTurn, speaker: String) {
        self.turn = turn
        self.speaker = speaker
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: ManageLayout.SettingsSheet.rowTextGap) {
            Text(speaker)
                .hmType(DesignTokens.TypeScale.caption)
                .foregroundStyle(Color.hmMuted)
            if let meaning = turn.meaning {
                Text(meaning).foregroundStyle(Color.hmText)
                Text(turn.words)
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(Color.hmMuted)
                    .environment(\.locale, Locale(identifier: "ja"))
            } else {
                Text(turn.words).foregroundStyle(Color.hmText)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .textSelection(.enabled)
        .accessibilityElement(children: .combine)
    }
}
