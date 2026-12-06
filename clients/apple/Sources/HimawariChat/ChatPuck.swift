import HimawariDesign
import SwiftUI

struct ChatPuck: View {
    let busy: Bool
    let open: (() -> Void)?

    var body: some View {
        if let open {
            Button(action: open) { disc }
                .buttonStyle(.pressable)
                .contentShape(Circle())
                .accessibilityLabel(Text(L.text("chat.herPage")))
                .accessibilityAddTraits(.isHeader)
        } else {
            disc
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text(verbatim: "Himawari"))
                .accessibilityAddTraits(.isHeader)
        }
    }

    private var disc: some View {
        GlassMark(
            side: DesignTokens.Chat.puckSize,
            mark: DesignTokens.Chat.puckMark,
            motion: busy ? .flowing(speed: Double(DesignTokens.Chat.puckBusySpeed)) : .idling,
            seeds: Int(DesignTokens.Chat.puckSeeds)
        )
    }
}

struct EmptyChatFlower: View {
    @State private var start = Date()

    var body: some View {
        VStack(spacing: DesignTokens.Chat.emptyWordmarkGap) {
            SunflowerMark(motion: .growingOnce(from: start), finish: .beads)
                .frame(width: DesignTokens.Chat.emptyMark, height: DesignTokens.Chat.emptyMark)
            Wordmark(size: DesignTokens.Chat.emptyWordmarkSize, lineHeight: DesignTokens.Avatar.wordmarkLineHeight)
        }
        .accessibilityHidden(true)
        .allowsHitTesting(false)
    }
}
