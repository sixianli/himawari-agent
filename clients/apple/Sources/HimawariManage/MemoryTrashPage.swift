import HimawariCore
import HimawariDesign
import SwiftUI

struct MemoryTrashPage: View {
    let store: MemoryStore
    let back: () -> Void
    @State private var failed = false

    var body: some View {
        GroupedPage(M.trashTitle) {
            Section {
                ForEach(store.trashed) { item in
                    TrashRow(item: item, now: Date()) { recover(item) }
                }
            } footer: {
                Text(M.trashFoot).foregroundStyle(Color.hmMuted)
            }
        }
        .alert(M.actionFailed, isPresented: $failed) {}
    }

    private func recover(_ item: MemoryItem) {
        Task {
            do {
                try await store.recover(item, reason: M.confirmRecover)
                if store.trashed.isEmpty { back() }
            } catch {
                failed = true
            }
        }
    }
}

struct TrashRow: View {
    let item: MemoryItem
    let now: Date
    let recover: () -> Void

    var body: some View {
        LabeledContent {
            Button(M.recover, action: recover)
                .buttonStyle(.bordered)
                .foregroundStyle(Color.hmText)
        } label: {
            Text(item.text).foregroundStyle(Color.hmText)
            if let line = Self.line(item, now: now) {
                Text(line).foregroundStyle(Color.hmMuted)
            }
        }
    }

    static func line(_ item: MemoryItem, now: Date) -> String? {
        guard let trashed = Timestamp.parse(item.updatedAt ?? item.recordedAt), let deadline = MemoryStore.trashDeadline(of: item) else { return nil }
        let left = max(1, Int((deadline.timeIntervalSince(now) / 86_400).rounded(.up)))
        return M.trashedLine(trashed, daysLeft: left)
    }
}
