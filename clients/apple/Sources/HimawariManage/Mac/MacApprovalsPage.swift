#if os(macOS)
import HimawariCore
import HimawariDesign
import SwiftUI

struct MacApprovalsPage: View {
    let model: DeviceActionsModel
    let openChat: () -> Void
    @State private var selection: String?

    var body: some View {
        ListAndDetail((model.pending + model.handled).map(\.id), selection: $selection) {
            Section {
                ForEach(model.pending) { row($0, detail: $0.display?.origin?.threadTitle ?? model.source(of: $0)) }
            }
            if !model.handled.isEmpty {
                Section {
                    ForEach(model.handled) { row($0, detail: L.text("approval.status.\($0.status)")) }
                } header: {
                    ListedHeader(L.text("approval.segment.handled"))
                }
            }
        } detail: { id in
            if let approval = (model.pending + model.handled).first(where: { $0.id == id }) {
                MacApprovalDetail(model: model, approval: approval, openChat: openChat)
            }
        } nothing: {
            EmptyView()
        }
        .task {
            await model.refresh()
            await model.loadHandled()
        }
    }

    private func row(_ approval: PendingApproval, detail: String?) -> some View {
        ListedRow(approval.id) { ListedTitle(approval.title, detail: detail) }
    }
}

private struct MacApprovalDetail: View {
    let model: DeviceActionsModel
    let approval: PendingApproval
    let openChat: () -> Void
    @State private var allowFor: ApprovalAllowFor = .once
    @Environment(\.openBrowserLive) private var openBrowserLive
    @Environment(\.heldFileStore) private var heldFiles

    private var waiting: Bool {
        approval.status == ApprovalStatus.pending.rawValue && model.pending.contains { $0.id == approval.id }
    }

    var body: some View {
        DetailPane(approval.title, note: approval.display?.bodyPreview ?? model.source(of: approval)) {
            DetailRows {
                DetailRow(L.text("approval.why"), ApprovalWords.why(approval))
                if let origin = approval.display?.origin {
                    DetailRow(L.text("approval.from"), ApprovalWords.from(origin))
                }
                if !waiting {
                    DetailRow(L.text("approval.result"), L.text("approval.status.\(approval.status)"))
                }
            }
            if approval.changesFile, let heldFiles {
                HeldFileChangeLink(store: heldFiles, approvalId: approval.id)
            }
            if waiting {
                if approval.display?.handOver == nil {
                    AllowancePicker(approval: approval, days: model.allowanceDays, selection: $allowFor)
                        .fixedSize(horizontal: approval.allowanceLimit == nil, vertical: false)
                }
                DetailButtons {
                    if let handOver = approval.display?.handOver {
                        Button(L.text("handOver.takeOver")) { takeOver(handOver) }
                            .prominentButton(.bordered)
                    } else {
                        Button(ApprovalWords.confirm(approval)) { decide(true) }
                            .prominentButton(.bordered)
                            .accessibilityIdentifier("approval.confirm")
                    }
                    Button(ApprovalWords.decline(approval)) { decide(false) }
                        .accessibilityIdentifier("approval.decline")
                }
                .disabled(model.busy.contains(approval.id))
            }
            if approval.display?.origin != nil {
                DetailButtons { Button(L.text("approval.showInChat"), action: openChat) }
            }
            if let problem = model.problem {
                Text(problem)
                    .hmType(DesignTokens.TypeScale.secondary)
                    .foregroundStyle(Color.hmDanger)
            }
        }
    }

    private func takeOver(_ handOver: PendingApproval.HandOver) {
        guard let openBrowserLive else { return openChat() }
        openBrowserLive(BrowserLiveOpening(threadId: approval.intent.threadId, runId: approval.intent.runId, browser: handOver.browser, takeOver: true, spot: handOver.spot))
    }

    private func decide(_ approved: Bool) {
        Task { await model.respond(approval, approved: approved, allowFor: approved ? allowFor : .once) }
    }
}
#endif
