#if os(macOS)
import HimawariCore
import HimawariDesign
import SwiftUI

struct MacApprovalsPage: View {
    enum Shown: Hashable {
        case approval(String)
        case agent(String)
        case project(String)
        case batch(String)
        case handledProject(String)
    }

    let model: DeviceActionsModel
    let openChat: () -> Void
    @State private var selection: Shown?

    private var waiting: WaitingStore { model.waiting }
    private var handled: [HandledEntry] { HandledEntry.merged(approvals: model.handled, handled: waiting.handled) }

    var body: some View {
        let handled = handled
        ListAndDetail(waitingIds + handled.map(Self.shown), selection: $selection) {
            Section {
                ForEach(model.pending) { approval in
                    row(.approval(approval.id), approval.title, approval.display?.origin?.threadTitle ?? model.source(of: approval))
                }
                ForEach(waiting.agents) { agent in
                    row(.agent(agent.id), M.agentSent(agent.name, agent.total), agent.previews.first)
                }
                ForEach(waiting.projects) { project in
                    row(.project(project.id), M.projectNotesAsk(project.connectionName), M.projectNotesName(project.projectName))
                }
            }
            if !handled.isEmpty {
                Section {
                    ForEach(handled) { entry in row(Self.shown(entry), Self.title(entry), Self.outcome(entry)) }
                } header: {
                    ListedHeader(L.text("approval.segment.handled"))
                }
            }
            notes
        } detail: { shown in
            detail(shown)
        } nothing: {
            nothing(model.pendingPhase)
        }
        .task {
            await model.refresh()
            await model.loadHandled()
        }
    }

    private var waitingIds: [Shown] {
        model.pending.map { .approval($0.id) } + waiting.agents.map { .agent($0.id) } + waiting.projects.map { .project($0.id) }
    }

    private func row(_ id: Shown, _ title: String, _ detail: String?) -> some View {
        ListedRow(id) { ListedTitle(title, detail: detail) }
    }

    @ViewBuilder
    private var notes: some View {
        let texts = Set(model.noticesWithoutRequest() + waiting.noticesWithoutCard).sorted()
        ForEach(texts, id: \.self) { FailureNote($0).padding(.horizontal, DesignTokens.Size.rowGap) }
        if model.pendingPhase == .failed || model.handledPhase == .failed {
            LoadFailedState(title: L.text("approval.partlyUnread")) { await model.tryAgain() }
        }
    }

    @ViewBuilder
    private func nothing(_ phase: ReadPhase) -> some View {
        switch phase {
        case .loading: LoadingState()
        case .failed: LoadFailedState(title: L.text("approval.unread")) { await model.tryAgain() }
        case .loaded: EmptyStateView(Text(L.text("approval.empty")))
        }
    }

    @ViewBuilder
    private func detail(_ shown: Shown) -> some View {
        switch shown {
        case .approval(let id):
            if let approval = (model.pending + model.handled).first(where: { $0.id == id }) {
                MacApprovalDetail(model: model, approval: approval, openChat: openChat)
            }
        case .agent(let id):
            if let agent = waiting.agents.first(where: { $0.id == id }) {
                PaneStack { WaitingAgentItemsPage(store: waiting, agent: agent) { selection = nil } }
            }
        case .project(let id):
            if let project = waiting.projects.first(where: { $0.id == id }) {
                MacWaitingProject(store: waiting, project: project)
            }
        case .batch(let id):
            if let batch = waiting.handled?.batches.first(where: { $0.id == id }) {
                PaneStack { HandledBatchItemsPage(store: waiting, batch: batch) { selection = nil } }
            }
        case .handledProject(let id):
            if let project = waiting.handled?.projects.first(where: { $0.id == id }) {
                DetailPane(Self.title(.project(project)), note: Self.outcome(.project(project))) {
                    Text(M.projectNotesFoot)
                        .hmType(DesignTokens.TypeScale.body)
                        .foregroundStyle(Color.hmMuted)
                }
            }
        }
    }

    private static func shown(_ entry: HandledEntry) -> Shown {
        switch entry {
        case .approval(let approval): .approval(approval.id)
        case .batch(let batch): .batch(batch.id)
        case .project(let project): .handledProject(project.id)
        }
    }

    private static func title(_ entry: HandledEntry) -> String {
        switch entry {
        case .approval(let approval): approval.title
        case .batch(let batch): M.agentSent(batch.name, batch.saved + batch.declined)
        case .project(let project): M.projectNotesHandled(project.projectName, project.connectionName)
        }
    }

    private static func outcome(_ entry: HandledEntry) -> String {
        switch entry {
        case .approval(let approval): L.text("approval.status.\(approval.status)")
        case .batch(let batch): M.batchOutcome(saved: batch.saved, declined: batch.declined)
        case .project(let project): M.projectOutcome(project.approval)
        }
    }
}

private struct MacWaitingProject: View {
    let store: WaitingStore
    let project: WaitingProject

    var body: some View {
        DetailPane(M.projectNotesAsk(project.connectionName), note: M.projectNotesName(project.projectName)) {
            Text(M.projectNotesUse)
                .hmType(DesignTokens.TypeScale.body)
                .foregroundStyle(Color.hmText)
            DetailButtons {
                Button(M.approveProject) { answer(true) }
                    .prominentButton(.bordered)
                    .accessibilityIdentifier("waiting-project.approve")
                Button(M.declineProject) { answer(false) }
                    .accessibilityIdentifier("waiting-project.decline")
            }
            .disabled(store.busy.contains(project.id))
            if let notice = store.notices[project.id] { FailureNote(notice) }
        }
    }

    private func answer(_ approve: Bool) {
        Task { await store.answer(project, approve: approve) }
    }
}

private struct MacPhoneCardRows: View {
    let card: PhoneCard
    let japanese: Bool

    var body: some View {
        let words = PhoneCardWords(card: card)
        DetailRow(M.phoneNumber, words.number.joined(separator: "\n"))
        DetailRow(M.phoneCardPurpose, card.purpose)
        DetailRow(M.phoneCardAgree, words.agreement.joined(separator: "\n"))
        DetailRow(M.phoneCardTells, words.told.joined(separator: "\n"))
        DetailRow(M.phoneCardOpening, japanese ? card.opening.words : card.opening.meaning)
        DetailRow(M.phoneCardWhen, words.when.joined(separator: "\n"))
        DetailRow(M.phoneCost, M.phoneCardCost(card.mostYen, month: card.monthYen, limit: card.mostYenAMonth))
    }
}

private struct MacApprovalDetail: View {
    let model: DeviceActionsModel
    let approval: PendingApproval
    let openChat: () -> Void
    @State private var allowFor: ApprovalAllowFor = .once
    @State private var passwordAsk: PasswordAsk?
    @State private var openingInJapanese = false
    @State private var editingPhoneCall = false
    @Environment(\.openBrowserLive) private var openBrowserLive
    @Environment(\.openPhoneCall) private var openPhoneCall
    @Environment(\.heldFileStore) private var heldFiles

    private var phoneCall: PhoneCard? {
        guard waiting, let callId = approval.display?.phoneCallId else { return nil }
        return model.phoneCards?.cards[callId]
    }

    private var facts: [PendingApproval.Card.Row] {
        (approval.display?.card?.rows ?? []) + (approval.display?.card?.fields ?? [])
    }

    private var waiting: Bool {
        approval.status == ApprovalStatus.pending.rawValue && model.pending.contains { $0.id == approval.id }
    }

    var body: some View {
        Group {
            if editingPhoneCall, let phoneCall, let phoneCards = model.phoneCards {
                PaneStack(close: { editingPhoneCall = false }) {
                    PhoneCardEditor(card: phoneCall, cards: phoneCards) { editingPhoneCall = false }
                }
            } else {
                card
            }
        }
        .modifier(PasswordCardPresentation(model: model, ask: $passwordAsk))
        .task(id: approval.display?.phoneCallId) {
            if waiting, let callId = approval.display?.phoneCallId { await model.phoneCards?.load(callId) }
        }
    }

    private var card: some View {
        DetailPane(approval.title, note: approval.display?.purchase == nil && phoneCall == nil && !approval.deletesFiles ? approval.display?.bodyPreview ?? model.source(of: approval) : nil) {
            if let purchase = approval.display?.purchase {
                PaymentHeadline(purchase: purchase, notices: approval.display?.card?.warnings ?? [])
            }
            DetailRows {
                if let phoneCall {
                    MacPhoneCardRows(card: phoneCall, japanese: openingInJapanese)
                } else {
                    ForEach(Array(facts.enumerated()), id: \.offset) { _, row in
                        DetailRow(row.label, row.shown, link: row.link)
                    }
                }
                DetailRow(L.text("approval.why"), ApprovalWords.why(approval))
                if let origin = approval.display?.origin {
                    DetailRow(L.text("approval.from"), ApprovalWords.from(origin))
                }
                if !waiting {
                    DetailRow(L.text("approval.result"), L.text("approval.status.\(approval.status)"))
                }
            }
            if let phoneCall {
                if phoneCall.overMonth {
                    Text(M.phoneCardOverMonth)
                        .hmType(DesignTokens.TypeScale.body)
                        .foregroundStyle(Color.hmCaution)
                        .accessibilityIdentifier("approval.warning")
                }
                DetailButtons {
                    Button(openingInJapanese ? M.phoneCardShowMeaning : M.phoneCardShowJapanese) { openingInJapanese.toggle() }
                        .accessibilityIdentifier("phone-card-language")
                    Button(M.phoneCardChange) { editingPhoneCall = true }
                        .accessibilityIdentifier("phone-card-change")
                }
            }
            if approval.display?.purchase == nil, phoneCall == nil {
                ForEach(Array((approval.display?.card?.warnings ?? []).enumerated()), id: \.offset) { _, warning in
                    Text(warning)
                        .hmType(DesignTokens.TypeScale.body)
                        .foregroundStyle(Color.hmCaution)
                }
            }
            if waiting { PaymentPageButton(approval: approval) {} }
            if approval.changesFile, let heldFiles {
                HeldFileChangeLink(store: heldFiles, approvalId: approval.id)
            }
            if approval.deletesFiles, let heldFiles {
                HeldDeletionFiles(store: heldFiles, approval: approval, answering: waiting)
            }
            if waiting, approval.deletesFiles, let heldFiles {
                HeldDeletionAnswers(model: model, approval: approval, store: heldFiles)
            } else if waiting {
                if approval.display?.handOver == nil, !approval.hasThreeAnswers, !approval.asksForPassword {
                    AllowancePicker(approval: approval, days: model.allowanceDays, selection: $allowFor)
                        .fixedSize(horizontal: approval.allowanceLimit == nil, vertical: false)
                }
                if let macApp = approval.display?.macApp, model.choice(for: macApp) == .onThatMac { MacAppElsewhereNote() }
                DetailButtons {
                    if let macApp = approval.display?.macApp, model.choice(for: macApp) == .here {
                        Button(L.text("macApp.always")) { Task { await model.alwaysUse(macApp, answering: approval) } }
                            .prominentButton(.bordered)
                            .accessibilityIdentifier("macApp.always")
                        Button(ApprovalWords.confirm(approval)) { decide(true) }
                            .accessibilityIdentifier("approval.confirm")
                    } else if approval.asksForPassword {
                        Button(approval.display?.passwordAsk == nil ? L.text("handOver.signIn") : ApprovalWords.confirm(approval), action: enterPassword)
                            .prominentButton(.bordered)
                            .accessibilityIdentifier("approval.password")
                    } else if let opening = BrowserLiveOpening(takingOver: approval) {
                        Button(ApprovalWords.confirm(approval)) { takeOver(opening) }
                            .prominentButton(.bordered)
                    } else {
                        Button(ApprovalWords.confirm(approval)) { decide(true) }
                            .prominentButton(.bordered)
                            .accessibilityIdentifier("approval.confirm")
                    }
                    if approval.hasThreeAnswers { MiddleAnswer(model: model, approval: approval) }
                    Button(ApprovalWords.decline(approval)) { decide(false) }
                        .accessibilityIdentifier("approval.decline")
                }
                .disabled(model.busy.contains(approval.id))
            }
            if approval.display?.origin != nil {
                DetailButtons { Button(L.text("approval.showInChat"), action: openChat) }
            }
            if let problem = model.notices[approval.id]?.text ?? model.problem { FailureNote(problem) }
        }
    }

    private func enterPassword() {
        guard let opening = BrowserLiveOpening(takingOver: approval) else {
            passwordAsk = PasswordAsk(approval: approval, takeOver: nil)
            return
        }
        passwordAsk = PasswordAsk(approval: approval) { takeOver(opening) }
    }

    private func takeOver(_ opening: BrowserLiveOpening) {
        guard let openBrowserLive else { return openChat() }
        openBrowserLive(opening)
    }

    private func decide(_ approved: Bool) {
        let calling = approved ? model.phoneCards?.callingNow(approval.display?.phoneCallId) : nil
        Task {
            if await model.respond(approval, approved: approved, allowFor: approved ? allowFor : .once), let calling { openPhoneCall?(calling) }
        }
    }
}
#endif
