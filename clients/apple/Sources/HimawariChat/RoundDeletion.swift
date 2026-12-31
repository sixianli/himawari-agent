import HimawariCore
import HimawariDesign
import SwiftUI

public struct ChatRoundDeletion: Sendable {
    public typealias Sheet = @MainActor (
        _ pick: ChatDeletionPick,
        _ chooseMore: (() -> Void)?,
        _ close: @escaping () -> Void,
        _ deleted: @escaping (DeletedRounds) -> Void
    ) -> AnyView

    public let sheet: Sheet
    public let putBack: @MainActor (_ deletionId: String) async throws -> Void

    public init(sheet: @escaping Sheet, putBack: @escaping @MainActor (_ deletionId: String) async throws -> Void) {
        self.sheet = sheet
        self.putBack = putBack
    }
}

struct RoundMarkedRow<Content: View>: View {
    let mark: RoundMark
    let pick: (String) -> Void
    @ViewBuilder let content: Content

    static var column: CGFloat { DesignTokens.Chat.attachRecentCheck + DesignTokens.Chat.replyQuoteGap }

    var body: some View {
        Button {
            pick(mark.round)
        } label: {
            HStack(alignment: .center, spacing: DesignTokens.Chat.replyQuoteGap) {
                PickCircle(picked: mark.picked).opacity(mark.leads ? 1 : 0)
                content.allowsHitTesting(false)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.pressable)
        .accessibilityAddTraits(mark.picked ? .isSelected : [])
        .accessibilityIdentifier(mark.leads ? "chat.round.pick" : "chat.round.part")
    }
}

#if os(iOS)
struct RoundPickHeader: View {
    let count: Int
    let cancel: () -> Void

    var body: some View {
        ZStack {
            Text(L.format("chat.pick.count", count))
                .font(.headline)
                .foregroundStyle(Color.hmText)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("chat.pick.count")
            HStack {
                Spacer()
                Button(L.text("chat.pick.cancel"), action: cancel)
                    .buttonStyle(.glass)
                    .buttonBorderShape(.capsule)
                    .controlSize(.large)
                    .tint(Color.hmText)
                    .accessibilityIdentifier("chat.pick.cancel")
            }
        }
        .padding(.horizontal, DesignTokens.Size.composerInsetX)
    }
}
#endif

struct RoundPickBar: View {
    let count: Int
    let delete: () -> Void
    let cancel: () -> Void

    #if os(macOS)
    var body: some View {
        HStack(spacing: DesignTokens.Chat.replyQuoteGap) {
            Text(L.format("chat.pick.count", count))
                .hmType(DesignTokens.TypeScale.body)
                .foregroundStyle(Color.hmText)
                .accessibilityIdentifier("chat.pick.count")
            Spacer(minLength: 0)
            Button(L.text("chat.pick.cancel"), action: cancel)
                .keyboardShortcut(.cancelAction)
                .accessibilityIdentifier("chat.pick.cancel")
            Button(role: .destructive, action: delete) {
                Text(L.format("chat.pick.delete", count))
                    .foregroundStyle(Color.hmDanger)
                    .opacity(count == 0 ? DesignTokens.Options.staleOpacity : 1)
            }
            .disabled(count == 0)
            .accessibilityIdentifier("chat.pick.delete")
        }
        .buttonStyle(.bordered)
        .buttonBorderShape(.capsule)
        .padding(.horizontal, DesignTokens.Size.composerInsetX)
        .frame(height: DesignTokens.Size.composerHeight)
        .glassEffect(.regular, in: Capsule())
    }
    #else
    var body: some View {
        Button(role: .destructive, action: delete) {
            Text(L.format("chat.pick.delete", count))
                .fontWeight(.semibold)
                .foregroundStyle(Color.hmDanger)
                .opacity(count == 0 ? DesignTokens.Options.staleOpacity : 1)
                .frame(maxWidth: .infinity)
        }
        .buttonStyle(.glass)
        .buttonBorderShape(.capsule)
        .controlSize(.extraLarge)
        .disabled(count == 0)
        .accessibilityIdentifier("chat.pick.delete")
    }
    #endif
}

struct DeletedRoundsLine: View {
    let rounds: Int
    let working: Bool
    let putBack: () -> Void

    var body: some View {
        HStack(spacing: DesignTokens.Chat.listMarkerGap) {
            Text(L.format("chat.deleted.line", rounds))
                .foregroundStyle(Color.hmMuted)
            Button(action: putBack) {
                Text(L.text("chat.deleted.putBack"))
                    .fontWeight(.semibold)
                    .foregroundStyle(Color.hmText)
                    .frame(minWidth: DesignTokens.Size.minTapTarget, minHeight: DesignTokens.Size.minTapTarget)
                    .contentShape(Rectangle())
            }
            .disabled(working)
            .accessibilityIdentifier("chat.deleted.putBack")
        }
        .hmType(DesignTokens.TypeScale.caption)
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat.deleted.line")
    }
}
