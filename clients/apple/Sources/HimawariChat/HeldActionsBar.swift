import HimawariCore
import HimawariDesign
import SwiftUI

struct HeldActionsBar: View {
    let entries: [DoneAction]
    let working: Bool
    let withdraw: ([String]) -> Void
    @Environment(\.listClock) private var listClock
    @State private var open = false
    @State private var picked: Set<String> = []

    var body: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Chat.listMarkerGap) {
            HStack(spacing: DesignTokens.Chat.replyQuoteGap) {
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    Text(said(at: listClock ?? context.date))
                        .hmType(DesignTokens.TypeScale.secondary)
                        .foregroundStyle(Color.hmText)
                        .monospacedDigit()
                        .lineLimit(2)
                        .accessibilityIdentifier("held-bar")
                }
                Spacer(minLength: 0)
                Button {
                    if entries.count == 1 {
                        withdraw(entries.map(\.entryId))
                    } else {
                        picked = open ? [] : Set(entries.map(\.entryId))
                        open.toggle()
                    }
                } label: {
                    Text(open ? L.text("held.collapse") : L.text("held.withdraw"))
                        .frame(minWidth: DesignTokens.Size.minTapTarget, minHeight: DesignTokens.Size.minTapTarget)
                        .contentShape(Rectangle())
                }
                .hmType(DesignTokens.TypeScale.rowAction)
                .foregroundStyle(Color.hmLink)
                .buttonStyle(.pressable)
                .disabled(working)
                .accessibilityIdentifier("held-withdraw")
            }
            if open {
                ForEach(entries) { entry in
                    let on = picked.contains(entry.entryId)
                    Button {
                        if on { picked.remove(entry.entryId) } else { picked.insert(entry.entryId) }
                    } label: {
                        HStack(spacing: DesignTokens.Chat.replyQuoteGap) {
                            Icon(on ? .circleCheck : .check, size: DesignTokens.Chat.attachRowIcon)
                                .foregroundStyle(on ? Color.hmText : Color.hmMuted)
                                .opacity(on ? 1 : 0.35)
                            Text(entry.shownTitle)
                                .hmType(DesignTokens.TypeScale.secondary)
                                .foregroundStyle(Color.hmText)
                                .lineLimit(2)
                            Spacer(minLength: 0)
                        }
                        .frame(minHeight: DesignTokens.Size.minTapTarget)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.pressable)
                    .accessibilityAddTraits(on ? .isSelected : [])
                    .accessibilityIdentifier("held-pick-\(entry.entryId)")
                }
                Button {
                    withdraw(entries.map(\.entryId).filter { picked.contains($0) })
                    open = false
                } label: {
                    Text(pickedLabel)
                        .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.minTapTarget)
                        .contentShape(Rectangle())
                }
                .hmType(DesignTokens.TypeScale.rowAction)
                .foregroundStyle(picked.isEmpty ? Color.hmMuted : Color.hmDangerOnGlass)
                .disabled(picked.isEmpty || working)
                .accessibilityIdentifier("held-withdraw-picked")
            }
        }
        .padding(.vertical, DesignTokens.Chat.listMarkerGap)
        .padding(.horizontal, DesignTokens.Size.composerInsetX)
        .glassEffect(.regular, in: RoundedRectangle(cornerRadius: DesignTokens.Chat.codeRadius, style: .continuous))
        .onChange(of: entries.map(\.entryId)) { _, ids in
            picked.formIntersection(ids)
            if ids.count < 2 { open = false }
        }
    }

    private func said(at date: Date) -> String {
        let first = entries.first?.shownTitle ?? ""
        return entries.count > 1
            ? L.format("held.barSeveral", secondsLeft(at: date), first, entries.count)
            : L.format("held.bar", secondsLeft(at: date), first)
    }

    private var pickedLabel: String {
        if picked.isEmpty { return L.text("held.nonePicked") }
        if picked.count == entries.count { return L.text("held.withdrawAll") }
        return L.format("held.withdrawSome", picked.count)
    }

    private func secondsLeft(at date: Date) -> Int {
        let last = entries.compactMap(\.holdUntil).max() ?? date
        return max(0, Int(last.timeIntervalSince(date).rounded(.up)))
    }
}
