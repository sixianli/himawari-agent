import HimawariCore
#if canImport(UIKit)
import UIKit
#endif
import HimawariDesign
import os
import SwiftUI

struct ApprovalCard: View {
    var place = ConsentPlace.page
    let approval: PendingApproval
    var phoneCards: PhoneCards? = nil
    let allowanceDays: Int?
    let busy: Bool
    let notice: String?
    var systemAsks: String? = nil
    let open: () -> Void
    let respond: (Bool, ApprovalAllowFor) -> Void
    @State private var allowFor: ApprovalAllowFor = .once
    @Environment(\.heldFileStore) private var heldFiles

    var body: some View {
        ConsentCard(
            place: place,
            busy: busy,
            notice: notice,
            decline: ConsentChoice(label: ApprovalWords.decline(approval)) { respond(false, .once) },
            confirm: ConsentChoice(label: ApprovalWords.confirm(approval)) { respond(true, allowFor) }
        ) {
            Button(action: open) {
                if let purchase = approval.display?.purchase {
                    ConsentHeadingRow(origin: origin) {
                        PaymentHeadline(purchase: purchase, notices: approval.display?.card?.warnings ?? [])
                    }
                } else {
                    ConsentHeading(
                        title: approval.title,
                        lines: approval.display?.card == nil ? [approval.display?.bodyPreview].compactMap { $0 } : [],
                        origin: origin,
                        wholeLines: approval.ordersProject || approval.changesSoul
                    )
                }
            }
            .buttonStyle(.pressable)
            .accessibilityHint(Text(L.text("approval.open")))
        } extra: {
            ApprovalFacts(approval: approval, phoneCards: phoneCards)
            PaymentPageButton(approval: approval) {}
            if approval.changesFile, let heldFiles {
                HeldFileChangeLink(store: heldFiles, approvalId: approval.id)
            }
            AllowancePicker(approval: approval, days: allowanceDays, selection: $allowFor)
            if let systemAsks { SystemAsksNext(name: systemAsks) }
        }
    }

    private var origin: String? {
        approval.display?.origin?.chatApp.map { L.format("approval.asked.in", $0) }
    }
}

struct SystemAsksNext: View {
    let name: String

    var body: some View {
        Text(L.format("access.systemAsksNext", name))
            .hmType(DesignTokens.TypeScale.caption)
            .foregroundStyle(Color.hmMuted)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityIdentifier("access.systemAsksNext")
    }
}

struct PaymentHeadline: View {
    let purchase: PendingApproval.Purchase
    let notices: [String]

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(Array(notices.enumerated()), id: \.offset) { _, notice in
                Text(notice)
                    .hmType(DesignTokens.TypeScale.navTitle)
                    .foregroundStyle(Color.hmText)
                    .accessibilityIdentifier("payment.notice")
            }
            Text(verbatim: "\(purchase.shop) · \(purchase.site)")
                .hmType(DesignTokens.TypeScale.secondary)
                .foregroundStyle(Color.hmMuted)
            Text(verbatim: purchase.total)
                .hmType(DesignTokens.TypeScale.title1)
                .foregroundStyle(Color.hmText)
                .monospacedDigit()
                .accessibilityIdentifier("payment.total")
        }
        .multilineTextAlignment(.leading)
    }
}

struct PaymentPageButton: View {
    let approval: PendingApproval
    let leave: () -> Void
    @Environment(\.openBrowserLive) private var openBrowserLive

    var body: some View {
        if let opening = BrowserLiveOpening(lookingAtPaymentOf: approval), let openBrowserLive {
            Button {
                leave()
                openBrowserLive(opening)
            } label: {
                Text(L.text("payment.page"))
                    .hmType(DesignTokens.TypeScale.secondary)
                    .foregroundStyle(Color.hmText)
                    .underline()
                    .padding(.vertical, 10)
                    .contentShape(Rectangle())
            }
            .accessibilityIdentifier("payment.page")
        }
    }
}

struct ApprovalCardFacts: View {
    let card: PendingApproval.Card
    var showsWarnings = true

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            ApprovalRows(rows: card.rows)
            ForEach(Array((showsWarnings ? card.warnings : []).enumerated()), id: \.offset) { _, warning in
                Text(warning)
                    .hmType(DesignTokens.TypeScale.secondary)
                    .foregroundStyle(Color.hmCaution)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("approval.warning")
            }
        }
    }
}

struct ApprovalRows: View {
    let rows: [PendingApproval.Card.Row]

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                if let link = row.link {
                    Link(destination: link) {
                        line(row).frame(minHeight: DesignTokens.Size.minTapTarget).contentShape(Rectangle())
                    }
                    .accessibilityIdentifier("approval.link")
                } else {
                    line(row).accessibilityElement(children: .combine)
                }
            }
        }
    }

    private func line(_ row: PendingApproval.Card.Row) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline, spacing: 16) {
                label(row)
                Spacer(minLength: 0)
                value(row).lineLimit(1)
            }
            VStack(alignment: .leading, spacing: 2) {
                label(row)
                value(row).frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    private func label(_ row: PendingApproval.Card.Row) -> some View {
        Text(row.label)
            .hmType(DesignTokens.TypeScale.secondary)
            .foregroundStyle(Color.hmMuted)
    }

    private func value(_ row: PendingApproval.Card.Row) -> some View {
        Text(row.shown)
            .hmType(DesignTokens.TypeScale.secondary)
            .foregroundStyle(Color.hmText)
            .underline(row.link != nil)
    }
}

extension BrowserLiveOpening {
    public init?(takingOver approval: PendingApproval) {
        guard let handOver = approval.display?.handOver else { return nil }
        self.init(threadId: approval.intent.threadId, runId: approval.intent.runId, takeOver: true, spot: handOver.spot, card: approval.id)
    }

    init?(lookingAtPaymentOf approval: PendingApproval) {
        guard approval.display?.purchase != nil else { return nil }
        self.init(threadId: approval.intent.threadId, runId: approval.intent.runId, takeOver: false)
    }
}

struct HandOverCard: View {
    var place = ConsentPlace.page
    let approval: PendingApproval
    let busy: Bool
    let notice: String?
    let signIn: (() -> Void)?
    let takeOver: () -> Void
    let decline: () -> Void

    var body: some View {
        switch place {
        case .chat:
            VStack(alignment: .leading, spacing: 14) { parts }
                .himawariCard(padding: EdgeInsets(top: 18, leading: 18, bottom: 18, trailing: 18))
        case .page:
            Section {
                Group { parts }
                    .listRowSeparator(.hidden)
            }
        }
    }

    @ViewBuilder
    private var parts: some View {
        VStack(alignment: .leading, spacing: 4) {
            if signIn != nil {
                Text(L.text("handOver.needsYou"))
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(Color.hmMuted)
            }
            Text(approval.title)
                .hmType(DesignTokens.TypeScale.navTitle)
                .foregroundStyle(Color.hmText)
                .accessibilityIdentifier("handOver.title")
            if let body = approval.display?.bodyPreview {
                Text(body)
                    .hmType(DesignTokens.TypeScale.secondary)
                    .foregroundStyle(Color.hmMuted)
            }
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        if signIn == nil, let card = approval.display?.card { ApprovalCardFacts(card: card) }
        if let notice { FailureNote(notice) }
        ButtonPair {
            Button(signIn == nil || approval.display?.passwordAsk != nil ? ApprovalWords.confirm(approval) : L.text("handOver.signIn"), action: signIn ?? takeOver)
                .prominentButton()
                .accessibilityIdentifier(signIn == nil ? "handOver.takeOver" : "handOver.signIn")
        } other: {
            Button(ApprovalWords.decline(approval), action: decline)
                .buttonStyle(.glass)
                .accessibilityIdentifier("handOver.decline")
        }
        .disabled(busy)
    }
}

struct FailureNote: View {
    let text: String

    init(_ text: String) {
        self.text = text
    }

    var body: some View {
        Text(text)
            .hmType(DesignTokens.TypeScale.caption)
            .foregroundStyle(Color.hmDanger)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityIdentifier("answer-not-done")
    }
}

enum ApprovalWords {
    static func confirm(_ approval: PendingApproval) -> String {
        let label = approval.display?.card?.confirm ?? approval.confirmLabel?.localized() ?? ""
        return label.isEmpty ? L.text("approval.confirm") : label
    }

    static func decline(_ approval: PendingApproval) -> String {
        let label = approval.display?.card?.decline ?? approval.declineLabel?.localized() ?? ""
        return label.isEmpty ? L.text("approval.deny") : label
    }

    static func why(_ approval: PendingApproval) -> String {
        approval.display?.askedBecause.ruleText.map { L.format("approval.why.rule", $0) } ?? L.text("approval.why.noRule")
    }

    static func from(_ origin: PendingApproval.Origin) -> String {
        [
            origin.threadTitle.map { L.format("approval.from.thread", $0) } ?? L.text("approval.from.unnamed"),
            origin.task.map { L.format("approval.from.task", $0) },
            origin.subthread.map { L.format("approval.from.subthread", $0) },
            origin.chatApp.map { L.format("approval.asked.in", $0) },
        ].compactMap { $0 }.joined(separator: " · ")
    }
}

public struct ApprovalsView: View {
    let model: DeviceActionsModel
    let opening: HerOpening?
    let openThread: ((String) -> Void)?
    let close: () -> Void
    @State private var segment: Int
    @State private var opened: PendingApproval?
    @State private var passwordAsk: PasswordAsk?
    @State private var revealed: HerOpening?

    public init(model: DeviceActionsModel, opening: HerOpening? = nil, startsHandled: Bool = false, openThread: ((String) -> Void)? = nil, close: @escaping () -> Void) {
        _segment = State(initialValue: startsHandled ? 1 : 0)
        self.model = model
        self.opening = opening
        self.openThread = openThread
        self.close = close
    }

    public var body: some View {
        list
            .modifier(OpensWaitingAnswers(model: model, opened: $opened, passwordAsk: $passwordAsk, openThread: openThread))
        .task(id: opening) {
            let reading = model.readAgain()
            reveal(in: model.pending)
            await reading.value
            guard !Task.isCancelled else { return }
            reveal(in: model.pending)
            await model.loadHandled()
            reveal(in: model.handled)
        }
    }

    private func reveal(in approvals: [PendingApproval]) {
        guard let approvalId = opening?.approvalId, revealed != opening, !Task.isCancelled,
              let found = approvals.first(where: { $0.id == approvalId })
        else { return }
        revealed = opening
        opened = found
    }

    private var list: some View {
        GroupedPage(L.text("approval.title")) {
            Section {
                SegmentPicker(
                    selection: $segment,
                    options: [(0, model.knownWaitingCount.map { L.format("approval.segment.pending", $0) } ?? L.text("approval.title")), (1, L.text("approval.segment.handled"))]
                )
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
            }
            if segment == 0 {
                readState(model.pendingPhase, empty: nothingWaiting ? "approval.empty" : nil)
                WaitingAnswers(model: model, opened: $opened, passwordAsk: $passwordAsk, openThread: openThread)
            } else {
                handled
            }
            WaitingLeftovers(model: model)
        }
        .refreshable {
            await model.refresh()
            await model.loadHandled()
        }
    }

    private var nothingWaiting: Bool {
        model.pending.isEmpty && model.waiting.agents.isEmpty && model.waiting.projects.isEmpty
    }

    @ViewBuilder
    private func readState(_ phase: ReadPhase, empty: String?) -> some View {
        switch phase {
        case .failed:
            LoadFailedState(title: L.text(empty == nil ? "approval.partlyUnread" : "approval.unread")) { await model.tryAgain() }
                .fillsPage()
        case .loading where empty != nil:
            ProgressView()
                .fillsPage()
        case .loaded:
            if let empty {
                EmptyStateView(Text(L.text(empty)))
                    .fillsPage()
            }
        case .loading:
            EmptyView()
        }
    }

    @ViewBuilder
    private var handled: some View {
        let entries = HandledEntry.merged(approvals: model.handled, handled: model.waiting.handled)
        readState(model.handledPhase, empty: entries.isEmpty ? "approval.handled.empty" : nil)
        if !entries.isEmpty {
            Section {
                ForEach(entries) { handledRow($0) }
            }
        }
    }

    @ViewBuilder
    private func handledRow(_ entry: HandledEntry) -> some View {
        switch entry {
        case .approval(let approval):
            NavigationLink {
                ApprovalDetailView(model: model, approval: approval, openThread: openThread) { opened = nil }
            } label: {
                HandledRow(title: approval.title, outcome: L.text("approval.status.\(approval.status)"))
            }
        case .batch(let batch):
            NavigationLink(value: HerPage.Page.handledBatch(batch)) {
                HandledRow(
                    title: M.agentSent(batch.name, batch.saved + batch.declined),
                    outcome: M.batchOutcome(saved: batch.saved, declined: batch.declined)
                )
            }
        case .project(let project):
            NavigationLink(value: HerPage.Page.agent(project.connectionId)) {
                HandledRow(title: M.projectNotesHandled(project.projectName, project.connectionName), outcome: M.projectOutcome(project.approval))
            }
        }
    }
}

struct WaitingAnswers: View {
    let model: DeviceActionsModel
    @Binding var opened: PendingApproval?
    @Binding var passwordAsk: PasswordAsk?
    let openThread: ((String) -> Void)?
    @Environment(\.openBrowserLive) private var openBrowserLive
    @Environment(\.heldFileStore) private var heldFiles

    var body: some View {
        ForEach(model.pending) { approval in
            if approval.display?.accessAsk != nil {
                AccessCard(model: model, approval: approval)
            } else if approval.display?.passwordAsk != nil {
                HandOverCard(approval: approval, busy: model.busy.contains(approval.id), notice: model.notices[approval.id]?.text, signIn: { passwordAsk = PasswordAsk(approval: approval, takeOver: nil) }, takeOver: {}) {
                    Task { await model.respond(approval, approved: false) }
                }
            } else if let opening = BrowserLiveOpening(takingOver: approval) {
                HandOverCard(approval: approval, busy: model.busy.contains(approval.id), notice: model.notices[approval.id]?.text, signIn: askPassword(approval, opening)) {
                    takeOver(opening)
                } decline: {
                    Task { await model.respond(approval, approved: false) }
                }
            } else if approval.hasThreeAnswers {
                ThreeAnswerCard(model: model, approval: approval)
            } else if approval.deletesFiles, let heldFiles {
                HeldDeletionCard(model: model, approval: approval, store: heldFiles) { opened = approval }
            } else {
                ApprovalCard(approval: approval, phoneCards: model.phoneCards, allowanceDays: model.allowanceDays, busy: model.busy.contains(approval.id), notice: model.notices[approval.id]?.text, systemAsks: model.systemAsksFirst(approval), open: { opened = approval }) { approved, allowFor in
                    Task { await model.respond(approval, approved: approved, allowFor: allowFor) }
                }
            }
        }
        ForEach(model.waiting.agents) { agent in
            WaitingAgentCard(store: model.waiting, agent: agent)
        }
        ForEach(model.waiting.projects) { project in
            WaitingProjectCard(store: model.waiting, project: project)
        }
    }

    private func takeOver(_ opening: BrowserLiveOpening) {
        if let openBrowserLive { openBrowserLive(opening) } else { openThread?(opening.threadId) }
    }

    private func askPassword(_ approval: PendingApproval, _ opening: BrowserLiveOpening) -> (() -> Void)? {
        guard approval.display?.handOver?.signIn != nil else { return nil }
        return { passwordAsk = PasswordAsk(approval: approval) { takeOver(opening) } }
    }
}

struct WaitingLeftovers: View {
    let model: DeviceActionsModel

    var body: some View {
        if !leftovers.isEmpty {
            Section {
                ForEach(leftovers, id: \.self) { FailureNote($0) }
            }
        }
    }

    private var leftovers: [String] {
        let texts = [model.problem].compactMap { $0 } + model.noticesWithoutRequest() + model.waiting.noticesWithoutCard
        return Set(texts).sorted()
    }
}

struct OpensWaitingAnswers: ViewModifier {
    let model: DeviceActionsModel?
    @Binding var opened: PendingApproval?
    @Binding var passwordAsk: PasswordAsk?
    let openThread: ((String) -> Void)?

    func body(content: Content) -> some View {
        content
            .modifier(PasswordCardPresentation(model: model, ask: $passwordAsk))
            .navigationDestination(isPresented: Binding(get: { opened != nil }, set: { if !$0 { opened = nil } })) {
                if let model, let opened {
                    ApprovalDetailView(model: model, approval: opened, openThread: openThread) { self.opened = nil }
                }
            }
    }
}

public struct InlineApprovalCard: View {
    let model: DeviceActionsModel
    let runId: String
    let openList: () -> Void
    let openSignIn: ((PasswordAsk) -> Void)?
    @State private var detail: PendingApproval?
    @Environment(\.heldFileStore) private var heldFiles
    @Environment(\.openBrowserLive) private var openBrowserLive
    @Environment(\.openPhoneCall) private var openPhoneCall

    public init(model: DeviceActionsModel, runId: String, openList: @escaping () -> Void, openSignIn: ((PasswordAsk) -> Void)?) {
        self.model = model
        self.runId = runId
        self.openList = openList
        self.openSignIn = openSignIn
    }

    public var body: some View {
        Group {
            let waiting = model.pending.filter { $0.intent.runId == runId }
            let given = model.access.lines(in: runId)
            let notices = model.noticesWithoutRequest(in: runId)
            if !waiting.isEmpty || (!given.isEmpty && notices.isEmpty) {
                VStack(spacing: 12) {
                    AccessLines(lines: given)
                    ForEach(waiting) { approval in
                        card(approval)
                    }
                }
            } else {
                VStack(alignment: .leading, spacing: 12) {
                    ForEach(notices, id: \.self) { FailureNote($0) }
                    Button(L.text("approval.openList"), action: openList)
                        .buttonStyle(.bordered)
                }
            }
        }
        .task { await model.refresh() }
        .sheet(item: $detail) { approval in
            ApprovalDetailView(model: model, approval: approval, openThread: nil) { detail = nil }
                .systemSheet(Text(L.text("approval.detail"))) { detail = nil }
                .roomOnMac()
        }
    }

    @ViewBuilder
    private func card(_ approval: PendingApproval) -> some View {
        if approval.display?.accessAsk != nil {
            AccessCard(place: .chat, model: model, approval: approval)
        } else if approval.display?.passwordAsk != nil {
            HandOverCard(place: .chat, approval: approval, busy: model.busy.contains(approval.id), notice: model.notices[approval.id]?.text, signIn: { enterPassword(approval) }, takeOver: {}) {
                Task { await model.respond(approval, approved: false) }
            }
        } else if let opening = BrowserLiveOpening(takingOver: approval), let openBrowserLive {
            HandOverCard(place: .chat, approval: approval, busy: model.busy.contains(approval.id), notice: model.notices[approval.id]?.text, signIn: signInAction(approval) { openBrowserLive(opening) }) {
                openBrowserLive(opening)
            } decline: {
                Task { await model.respond(approval, approved: false) }
            }
        } else if approval.hasThreeAnswers {
            ThreeAnswerCard(place: .chat, model: model, approval: approval)
        } else if approval.deletesFiles, let heldFiles {
            HeldDeletionCard(place: .chat, model: model, approval: approval, store: heldFiles) { detail = approval }
        } else {
            ApprovalCard(
                place: .chat,
                approval: approval,
                phoneCards: model.phoneCards,
                allowanceDays: model.allowanceDays,
                busy: model.busy.contains(approval.id),
                notice: model.notices[approval.id]?.text,
                systemAsks: model.systemAsksFirst(approval),
                open: { detail = approval }
            ) { approved, allowFor in
                let calling = approved ? model.phoneCards?.callingNow(approval.display?.phoneCallId) : nil
                Task {
                    let taken = await model.respond(approval, approved: approved, allowFor: allowFor)
                    if taken, let calling { openPhoneCall?(calling) }
                }
            }
        }
    }

    private func enterPassword(_ approval: PendingApproval) {
        if let openSignIn { openSignIn(PasswordAsk(approval: approval, takeOver: nil)) } else { detail = approval }
    }

    private func signInAction(_ approval: PendingApproval, takeOver: @escaping @MainActor () -> Void) -> (() -> Void)? {
        guard approval.display?.handOver?.signIn != nil, let openSignIn else { return nil }
        return {
            BrowserSignInTrace.logger.notice("asked approval=\(approval.id, privacy: .public)")
            openSignIn(PasswordAsk(approval: approval, takeOver: takeOver))
        }
    }
}

private enum BrowserSignInTrace {
    static let logger = Logger(subsystem: Bundle.main.bundleIdentifier ?? "himawari", category: "browser-sign-in")
}

public struct PasswordCardPresentation: ViewModifier {
    let model: DeviceActionsModel?
    @Binding var ask: PasswordAsk?

    public init(model: DeviceActionsModel?, ask: Binding<PasswordAsk?>) {
        self.model = model
        _ask = ask
    }

    public func body(content: Content) -> some View {
        content.sheet(item: $ask) { shown in
            if let model, let card = AskedPasswordCard(model: model, ask: shown, close: { ask = nil }) {
                card
                    .roomOnMac()
                    .onAppear { BrowserSignInTrace.logger.notice("shown approval=\(shown.id, privacy: .public)") }
            }
        }
        .onChange(of: ask?.id) { _, wanted in
            BrowserSignInTrace.logger.notice("wanted approval=\(wanted ?? "none", privacy: .public)")
        }
    }
}

public struct ApprovalDetailView: View {
    let model: DeviceActionsModel
    private let shown: PendingApproval
    let openThread: ((String) -> Void)?
    let back: () -> Void
    @State private var allowFor: ApprovalAllowFor = .once
    @State private var passwordAsk: PasswordAsk?
    @Environment(\.openBrowserLive) private var openBrowserLive
    @Environment(\.openPhoneCall) private var openPhoneCall
    @Environment(\.heldFileStore) private var heldFiles
    @Environment(\.dynamicTypeSize) private var typeSize

    public init(model: DeviceActionsModel, approval: PendingApproval, openThread: ((String) -> Void)? = nil, back: @escaping () -> Void) {
        self.model = model
        shown = approval
        self.openThread = openThread
        self.back = back
    }

    private var approval: PendingApproval { model.pending.first { $0.id == shown.id } ?? shown }

    public var body: some View {
        GroupedPage(L.text("approval.detail")) {
            Section {
                VStack(alignment: .leading, spacing: DesignTokens.Size.textGap) {
                    Text(approval.title)
                        .font(.headline)
                        .foregroundStyle(Color.hmText)
                    if let source = model.source(of: approval) {
                        Text(source)
                            .font(.footnote)
                            .foregroundStyle(Color.hmMuted)
                    }
                }
                if let purchase = approval.display?.purchase { PaymentHeadline(purchase: purchase, notices: []) }
                ApprovalFacts(approval: approval, phoneCards: approval.status == ApprovalStatus.pending.rawValue ? model.phoneCards : nil)
                if model.pending.contains(where: { $0.id == approval.id }) { PaymentPageButton(approval: approval, leave: back) }
                if approval.changesFile, let heldFiles {
                    HeldFileChangeLink(store: heldFiles, approvalId: approval.id)
                }
                if approval.deletesFiles, let heldFiles {
                    HeldDeletionFiles(store: heldFiles, approval: approval, answering: waits)
                }
                if approval.display?.accessAsk != nil { AccessWords(model: model, approval: approval) }
            }
            content
            if approval.display?.accessAsk == nil || approval.display?.origin != nil {
                Section {
                    if approval.display?.accessAsk == nil { reason }
                    if let origin = approval.display?.origin { from(origin) }
                }
            }
            if picksAllowance, typeSize.isAccessibilitySize {
                Section { allowance }
            }
        }
        .safeAreaInset(edge: .bottom) { answers }
        .modifier(PasswordCardPresentation(model: model, ask: $passwordAsk))
    }

    private var waits: Bool {
        approval.status == ApprovalStatus.pending.rawValue && model.pending.contains { $0.id == approval.id }
    }

    private var picksAllowance: Bool {
        waits && approval.display?.accessAsk == nil && !approval.hasThreeAnswers && !approval.deletesFiles && approval.display?.handOver == nil && !approval.asksForPassword && approval.allowanceLimit == nil
    }

    private var allowance: some View {
        AllowancePicker(approval: approval, days: model.allowanceDays, selection: $allowFor)
            .disabled(model.busy.contains(approval.id))
    }

    @ViewBuilder
    private var answers: some View {
        let notice = model.notices[approval.id]
        if waits || notice != nil {
            VStack(spacing: DesignTokens.Allowance.actionsGap) {
                if let notice { FailureNote(notice.text) }
                if waits, approval.hasThreeAnswers {
                    ThreeAnswers(model: model, approval: approval, answered: back)
                } else if waits, approval.deletesFiles, let heldFiles {
                    HeldDeletionAnswers(model: model, approval: approval, store: heldFiles, answered: back)
                } else if waits, approval.display?.accessAsk != nil {
                    AccessButton(model: model, approval: approval)
                } else if waits {
                    if picksAllowance, !typeSize.isAccessibilitySize { allowance }
                    if let name = model.systemAsksFirst(approval) { SystemAsksNext(name: name) }
                    ButtonPair {
                        if approval.display?.passwordAsk != nil {
                            Button(ApprovalWords.confirm(approval)) { passwordAsk = PasswordAsk(approval: approval, takeOver: nil) }.prominentButton()
                        } else if let opening = BrowserLiveOpening(takingOver: approval), approval.display?.handOver?.signIn != nil {
                            Button(L.text("handOver.signIn")) { passwordAsk = PasswordAsk(approval: approval) { takeOver(opening) } }.prominentButton()
                        } else if let opening = BrowserLiveOpening(takingOver: approval) {
                            Button(ApprovalWords.confirm(approval)) { takeOver(opening) }.prominentButton()
                        } else {
                            Button(ApprovalWords.confirm(approval)) { decide(true) }.prominentButton()
                        }
                    } other: {
                        Button(ApprovalWords.decline(approval)) { decide(false) }.buttonStyle(.glass)
                    }
                }
            }
            .disabled(model.busy.contains(approval.id))
            .padding(.horizontal)
            .padding(.vertical, 8)
            .background(.bar)
            .pinnedBar("approval.answers")
        }
    }

    private func takeOver(_ opening: BrowserLiveOpening) {
        if let openBrowserLive {
            back()
            openBrowserLive(opening)
        } else {
            openThread?(opening.threadId)
        }
    }

    @ViewBuilder
    private var content: some View {
        if !approval.deletesFiles, approval.display?.handOver != nil || approval.display?.card == nil, let body = approval.display?.bodyPreview {
            ContentSections(nil, text: body)
        }
        if let card = approval.display?.card {
            if !card.fields.isEmpty {
                Section {
                    ApprovalRows(rows: card.fields)
                } header: {
                    Text(L.text("approval.fields")).foregroundStyle(Color.hmMuted)
                }
            }
        }
    }

    private var reason: some View {
        fact(L.text("approval.why"), ApprovalWords.why(approval))
    }

    @ViewBuilder
    private func from(_ origin: PendingApproval.Origin) -> some View {
        let text = ApprovalWords.from(origin)
        if let openThread {
            Button { openThread(origin.threadId) } label: {
                HStack(spacing: DesignTokens.Size.rowGap) {
                    fact(L.text("approval.from"), text)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    RowChevron()
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.pressable)
        } else {
            fact(L.text("approval.from"), text)
        }
    }

    private func fact(_ title: String, _ detail: String) -> some View {
        VStack(alignment: .leading, spacing: DesignTokens.Size.textGap) {
            Text(title).foregroundStyle(Color.hmText)
            Text(detail)
                .font(.footnote)
                .foregroundStyle(Color.hmMuted)
        }
    }

    private func decide(_ approved: Bool) {
        let calling = approved ? model.phoneCards?.callingNow(approval.display?.phoneCallId) : nil
        Task {
            if await model.respond(approval, approved: approved, allowFor: approved ? allowFor : .once) {
                back()
                if let calling { openPhoneCall?(calling) }
            }
        }
    }
}

public struct DeviceAbilitiesSection: View {
    let model: DeviceActionsModel

    public init(model: DeviceActionsModel) {
        self.model = model
    }

    public var body: some View {
        Group {
            if !model.permissions.isEmpty {
                Section {
                    ForEach(model.permissions, id: \.id) { permission in
                        NavigationLink {
                            PermissionAbilitiesPage(model: model, permissionId: permission.id)
                        } label: {
                            LabeledContent {
                                Text(L.text("permission.status.\(permission.status.rawValue)")).foregroundStyle(Color.hmMuted)
                            } label: {
                                Text(permission.name).foregroundStyle(Color.hmText)
                            }
                        }
                    }
                } header: {
                    Text(L.text("abilities.allowedBySystem")).foregroundStyle(Color.hmMuted)
                }
            }
            AbilitiesListSection(model: model, abilities: model.abilitiesWithoutPermission)
            AbilityProblemRow(store: model.abilityStore)
        }
        .task { await model.refresh() }
    }
}

struct PhoneSharingSection: View {
    @Bindable var sharing: PhoneSharingChoice

    var body: some View {
        Section {
            Toggle(L.text("phoneSharing.staysOn"), isOn: $sharing.staysOn)
                .accessibilityIdentifier("phone-sharing.stays-on")
        } footer: {
            Text(L.text("phoneSharing.note")).foregroundStyle(Color.hmMuted)
        }
    }
}

struct PermissionAbilitiesPage: View {
    let model: DeviceActionsModel
    let permissionId: String
    @State private var primer: PermissionState?

    private var permission: PermissionState? { model.permissions.first { $0.id == permissionId } }

    var body: some View {
        SettingsPage {
            if let permission {
                Section {
                    Button { primer = permission } label: {
                        SettingsRow(
                            icon: nil,
                            title: L.text("abilities.systemAccess"),
                            value: L.text("permission.status.\(permission.status.rawValue)"))
                    }
                }
                AbilitiesListSection(model: model, abilities: model.abilities(under: permissionId))
                if model.runsPhoneApps(under: permissionId), let sharing = model.sharing { PhoneSharingSection(sharing: sharing) }
                AbilityProblemRow(store: model.abilityStore)
            }
        }
        .navigationTitle(permission?.name ?? "")
        .sheet(item: $primer) { shown in
            PermissionPrimerView(permission: model.permissions.first { $0.id == shown.id } ?? shown) {
                Task { await model.request(shown.id) }
            } close: {
                primer = nil
            }
            .sheetHeights([.medium, .large])
        }
    }
}

public struct PermissionPrimerView: View {
    let permission: PermissionState
    let ask: () -> Void
    let close: () -> Void
    @Environment(\.openURL) private var openURL

    public init(permission: PermissionState, ask: @escaping () -> Void, close: @escaping () -> Void) {
        self.permission = permission
        self.ask = ask
        self.close = close
    }

    public var body: some View {
        NavigationStack {
            content
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        SystemCloseButton(action: close)
                    }
                }
        }
    }

    private var content: some View {
        ReadingPage(color: .hmPage) {
            words
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, DesignTokens.Size.sheetPaddingHorizontal)
                .padding(.bottom, DesignTokens.Size.sheetPaddingBottom)
        }
        .scrollBounceBehavior(.basedOnSize)
        .safeAreaInset(edge: .bottom) {
            answer
                .padding(.horizontal, DesignTokens.Size.sheetPaddingHorizontal)
                .padding(.vertical)
                .background(.bar)
                .pinnedBar("permission.answer")
        }
    }

    private var words: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Size.rowGap) {
            Text(L.format("permission.title", permission.name))
                .hmType(DesignTokens.TypeScale.emptyTitle)
                .foregroundStyle(Color.hmText)
            Text(permission.purpose)
                .hmType(DesignTokens.TypeScale.body)
                .foregroundStyle(Color.hmText)
            switch permission.status {
            case .authorized:
                Text(L.text("permission.allowed"))
                    .hmType(DesignTokens.TypeScale.secondary)
                    .foregroundStyle(Color.hmMuted)
            case .notDetermined, .switchedOff:
                Text(L.text("permission.next"))
                    .hmType(DesignTokens.TypeScale.secondary)
                    .foregroundStyle(Color.hmMuted)
            case .denied, .unavailable:
                Text(L.format("permission.where", permission.settingsPath))
                    .hmType(DesignTokens.TypeScale.secondary)
                    .foregroundStyle(Color.hmMuted)
            }
        }
    }

    @ViewBuilder
    private var answer: some View {
        switch permission.status {
        case .notDetermined, .switchedOff:
            Button(L.text("permission.continue"), action: ask)
                .prominentButton()
                .controlSize(.large)
                .buttonSizing(.flexible)
        case .denied:
            Button(L.text("permission.openSettings")) {
                if let url = URL(string: SystemSettings.appURL) { openURL(url) }
            }
            .prominentButton()
            .controlSize(.large)
            .buttonSizing(.flexible)
        default:
            Button(L.text("common.done"), action: close)
                .buttonStyle(.glass)
                .controlSize(.large)
                .buttonSizing(.flexible)
        }
    }
}

enum SystemSettings {
    static var appURL: String {
        #if canImport(UIKit)
        UIApplication.openSettingsURLString
        #else
        "x-apple.systempreferences:"
        #endif
    }
}
