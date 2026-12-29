import HimawariCore
import HimawariDesign
import SwiftUI

struct ShownReceipt: Identifiable, Equatable {
    let id: String
}

extension ReceiptRow {
    private var time: String? {
        kind == .joined ? heardAt?.formatted(.dateTime.hour().minute()) : nil
    }

    var icon: IconName {
        switch kind {
        case .sending, .waitingForStep: .clock
        case .joined: .check
        case .jobDone: .refresh
        case .separate: .cornerDownRight
        }
    }

    var text: String {
        words.lead + words.tail
    }

    var words: (lead: String, tail: String) {
        switch kind {
        case .sending: return (L.text("receipt.sending"), "")
        case .waitingForStep: return (L.text("receipt.waiting"), "")
        case .jobDone: return (L.text("receipt.jobDone"), "")
        case .separate: return (L.text("receipt.separate"), "")
        case .joined:
            let around = L.text("receipt.joined").components(separatedBy: "%@")
            let ending = time.map { " · \($0)" } ?? ""
            return ((around.first ?? "") + job, (around.last ?? "") + ending)
        }
    }
}

struct ReceiptLine: View {
    let receipt: ReceiptRow
    let maxWidth: CGFloat
    let open: () -> Void
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        Button(action: open) {
            HStack(spacing: DesignTokens.Chat.bubbleGroupGap * 2) {
                Icon(receipt.icon, size: DesignTokens.IconSize.chevron)
                words
            }
            .hmType(DesignTokens.TypeScale.caption)
            .foregroundStyle(receipt.kind == .joined ? DesignTokens.Colors.success.color : Color.hmMuted)
            .padding(.top, DesignTokens.Chat.bubbleStepGap)
            .padding(.trailing, DesignTokens.Chat.bubbleStepGap)
            .frame(maxWidth: maxWidth, minHeight: DesignTokens.Size.minTapTarget, alignment: .topTrailing)
            .contentShape(Rectangle())
        }
        .buttonStyle(.pressable)
        .frame(maxWidth: .infinity, alignment: .trailing)
        .accessibilityLabel(Text(verbatim: receipt.text))
        .accessibilityHint(Text(L.text("receipt.hint")))
        .accessibilityIdentifier("chat.receipt")
    }

    @ViewBuilder
    private var words: some View {
        if dynamicTypeSize.isAccessibilitySize || receipt.kind != .joined {
            Text(verbatim: receipt.text)
                .multilineTextAlignment(.trailing)
        } else {
            HStack(spacing: 0) {
                Text(verbatim: receipt.words.lead)
                    .lineLimit(1)
                Text(verbatim: receipt.words.tail)
                    .monospacedDigit()
                    .fixedSize()
            }
        }
    }
}

struct ReceiptSheet: View {
    let store: ChatStore
    let threadId: String
    let messageId: String
    let place: PlaceWords?
    let close: () -> Void

    var body: some View {
        NavigationStack {
            ReceiptPage(store: store, threadId: threadId, messageId: messageId, place: place, close: close)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        SystemCloseButton(action: close)
                    }
                }
        }
    }
}

struct ReceiptPage: View {
    let store: ChatStore
    let threadId: String
    let messageId: String
    let place: PlaceWords?
    let close: () -> Void
    @State private var placing = false
    @State private var failed = false

    var body: some View {
        GroupedPage(L.text("receipt.title")) {
            if let receipt = store.receipts(in: threadId)[messageId] {
                Section { facts(receipt) }
                if let place { choices(receipt, by: place) }
            }
        }
        .task(id: store.receipts(in: threadId)[messageId]?.jobRunId) {
            guard let job = store.receipts(in: threadId)[messageId]?.jobRunId else { return }
            await store.showExecution(job, in: threadId)
        }
    }

    @ViewBuilder
    private func facts(_ receipt: RoundProgress.Receipt) -> some View {
        let job = store.jobName(receipt.jobRunId, askedIn: receipt.jobMessageId, in: threadId)
        fact("receipt.said", store.wordsSaid(messageId, in: threadId))
        if receipt.kind == .separate {
            fact("receipt.handled", L.format("receipt.separate.detail", job))
        } else {
            fact("receipt.into", job)
            if receipt.kind == .joined, let heardAt = receipt.heardAt {
                fact("receipt.from", store.followedFrom(messageId, job: receipt.jobRunId, heardAt: heardAt, in: threadId))
            } else {
                fact("receipt.now", store.receiptRow(receipt, of: messageId, in: threadId).text)
            }
            fact("receipt.before", L.text("receipt.kept"))
        }
    }

    private func fact(_ title: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: DesignTokens.Chat.backgroundRowLineGap) {
            Text(L.text(title))
                .font(.footnote)
                .foregroundStyle(Color.hmMuted)
            Text(verbatim: value)
                .foregroundStyle(Color.hmText)
                .textSelection(.enabled)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(title)
    }

    @ViewBuilder
    private func choices(_ receipt: RoundProgress.Receipt, by place: @escaping PlaceWords) -> some View {
        let jobs = store.jobsTheseWordsMayChange(messageId, receipt: receipt, in: threadId)
        Section {
            if receipt.kind != .separate {
                choice(L.text("receipt.apart"), identifier: "receipt.apart") { move(to: nil, by: place) }
            } else if jobs.count == 1, let job = jobs.first {
                choice(L.text("receipt.changes"), identifier: "receipt.changes") { move(to: job.id, by: place) }
            } else {
                ForEach(jobs) { job in
                    choice(job.name, identifier: "receipt.changes") { move(to: job.id, by: place) }
                }
            }
        } header: {
            if receipt.kind == .separate, jobs.count > 1 {
                Text(L.text("receipt.changes.which")).foregroundStyle(Color.hmMuted)
            }
        } footer: {
            if failed {
                Text(L.text("receipt.failed"))
                    .foregroundStyle(Color.hmDanger)
                    .accessibilityIdentifier("receipt.failed")
            }
        }
    }

    private func choice(_ title: String, identifier: String, act: @escaping () -> Void) -> some View {
        Button(action: act) {
            Text(verbatim: title)
                .foregroundStyle(placing ? Color.hmMuted : Color.hmText)
                .frame(maxWidth: .infinity)
                .contentShape(Rectangle())
        }
        .disabled(placing)
        .accessibilityIdentifier(identifier)
    }

    private func move(to jobRunId: String?, by place: @escaping PlaceWords) {
        guard !placing else { return }
        placing = true
        failed = false
        Task {
            defer { placing = false }
            do {
                try await store.placeWords(messageId, changing: jobRunId, in: threadId, by: place)
                close()
            } catch {
                failed = true
            }
        }
    }
}
