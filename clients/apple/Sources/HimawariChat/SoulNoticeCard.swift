import HimawariCore
import HimawariDesign
import SwiftUI

struct SoulNoticeCard: View {
    let notice: SoulNotice
    @Environment(\.chatOpensSoul) private var open
    @Environment(\.chatUndoesSoul) private var undo
    @State private var stage = Stage.changed

    private enum Stage {
        case changed
        case undoing
        case undone
        case failed
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            ForEach(Array(notice.changes.enumerated()), id: \.offset) { _, change in
                VStack(alignment: .leading, spacing: 4) {
                    if let before = change.before { part("chat.soul.before", before, Color.hmMuted) }
                    if let after = change.after { part("chat.soul.after", after, Color.hmText) }
                }
                .accessibilityElement(children: .combine)
            }
            if let outcome {
                Text(outcome)
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(stage == .failed ? Color.hmDanger : Color.hmMuted)
                    .accessibilityIdentifier("chat.soul.outcome")
            }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 10) { buttons }
                VStack(alignment: .leading, spacing: 10) { buttons }
            }
            .buttonStyle(.glass)
        }
        .himawariCard(padding: EdgeInsets(top: 14, leading: 16, bottom: 14, trailing: 16))
    }

    @ViewBuilder
    private var buttons: some View {
        if notice.canUndo, stage != .undone, undo != nil {
            Button(L.text("chat.soul.undo"), action: takeBack)
                .disabled(stage == .undoing)
                .accessibilityIdentifier("chat.soul.undo")
        }
        if let open {
            Button(L.text("chat.soul.open"), action: open)
                .accessibilityIdentifier("chat.soul.open")
        }
    }

    private var outcome: String? {
        switch stage {
        case .changed, .undoing: nil
        case .undone: L.text("chat.soul.undone")
        case .failed: L.text("chat.soul.failed")
        }
    }

    @ViewBuilder
    private func part(_ title: String, _ text: String, _ color: Color) -> some View {
        Text(L.text(title))
            .hmType(DesignTokens.TypeScale.caption)
            .foregroundStyle(Color.hmMuted)
        Text(text)
            .hmType(DesignTokens.TypeScale.secondary)
            .foregroundStyle(color)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func takeBack() {
        guard let undo, stage != .undoing else { return }
        stage = .undoing
        Task {
            do {
                try await undo(notice)
                stage = .undone
            } catch {
                stage = .failed
            }
        }
    }
}
