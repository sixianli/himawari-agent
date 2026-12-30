import HimawariCore
import HimawariDesign
import SwiftUI

struct ShownReceipt: Identifiable, Equatable {
    let id: String
}

extension ReceiptRow.Note {
    var text: String {
        switch self {
        case .sending: L.text("receipt.sending")
        case .waitingForStep: L.text("receipt.waiting")
        case .jobDone: L.text("receipt.jobDone")
        case .notMoved: L.text("receipt.failed")
        case let .heard(job): job.map { L.format("receipt.heard.job", $0) } ?? L.text("receipt.heard")
        }
    }
}

struct ReceiptLine: View {
    let receipt: ReceiptRow
    let maxWidth: CGFloat
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        Text(verbatim: receipt.note.text)
            .hmType(DesignTokens.TypeScale.caption)
            .foregroundStyle(receipt.note == .notMoved ? Color.hmDanger : Color.hmMuted)
            .lineLimit(dynamicTypeSize.isAccessibilitySize || receipt.note == .notMoved ? nil : 1)
            .truncationMode(.middle)
            .multilineTextAlignment(.trailing)
            .frame(maxWidth: maxWidth, alignment: .trailing)
            .frame(maxWidth: .infinity, alignment: .trailing)
            .accessibilityIdentifier("chat.receipt")
    }
}

struct ReceiptSheet: View {
    let store: ChatStore
    let threadId: String
    let messageId: String
    let close: () -> Void

    var body: some View {
        NavigationStack {
            ReceiptPage(store: store, threadId: threadId, messageId: messageId, close: close)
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
    let close: () -> Void

    var body: some View {
        GroupedPage(L.text("receipt.title")) {
            if let receipt = store.receipts(in: threadId)[messageId] {
                Section { facts(receipt) }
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
            } else if let now = store.receiptRows(in: threadId)[messageId] {
                fact("receipt.now", now.note.text)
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
}
