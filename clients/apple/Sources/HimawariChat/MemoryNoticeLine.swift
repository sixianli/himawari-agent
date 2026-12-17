import HimawariCore
import HimawariDesign
import SwiftUI

struct MemoryNoticeLine: View {
    let notice: MemoryNotice
    @Environment(\.chatOpensMemoryBatch) private var open

    var body: some View {
        if let open {
            Button { open(notice.batchIds) } label: {
                Text(Self.summary(notice) + L.text("chat.memory.dot") + L.text("chat.memory.view"))
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(Color.hmMuted)
                    .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.minTapTarget, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.pressable)
            .accessibilityLabel(Self.summary(notice))
            .accessibilityHint(L.text("chat.memory.view"))
        } else {
            Text(Self.summary(notice))
                .hmType(DesignTokens.TypeScale.caption)
                .foregroundStyle(Color.hmMuted)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    static func summary(_ notice: MemoryNotice) -> String {
        switch notice.kind {
        case .dream:
            return L.format("chat.memory.dream.trashed", notice.trashed)
        case .cascade:
            var parts: [String] = []
            let changed = notice.changed + notice.trashed
            if changed > 0 { parts.append(L.format("chat.memory.cascade.changed", changed)) }
            if notice.unsure > 0 { parts.append(L.format(changed > 0 ? "chat.memory.cascade.unsure" : "chat.memory.cascade.unsureOnly", notice.unsure)) }
            if notice.stale > 0 { parts.append(L.format(parts.isEmpty ? "chat.memory.cascade.staleOnly" : "chat.memory.cascade.stale", notice.stale)) }
            if notice.rulesChanged > 0 { parts.append(L.format("chat.memory.cascade.rulesChanged", notice.rulesChanged)) }
            if notice.rulesWaiting > 0 { parts.append(L.format("chat.memory.cascade.rulesWaiting", notice.rulesWaiting)) }
            if notice.rulesUnsure > 0 { parts.append(L.format("chat.memory.cascade.rulesUnsure", notice.rulesUnsure)) }
            return parts.joined(separator: L.text("chat.memory.separator"))
        }
    }
}
