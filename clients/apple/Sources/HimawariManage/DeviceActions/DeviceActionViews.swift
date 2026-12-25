import HimawariCore
#if canImport(UIKit)
import UIKit
#endif
import HimawariDesign
import os
import SwiftUI

struct ApprovalCard: View {
    let approval: PendingApproval
    let allowanceDays: Int?
    let busy: Bool
    let notice: String?
    let open: () -> Void
    let respond: (Bool, ApprovalAllowFor) -> Void
    @State private var allowFor: ApprovalAllowFor = .once
    @Environment(\.heldFileStore) private var heldFiles

    var body: some View {
        ConsentCard(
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
                        origin: origin
                    )
                }
            }
            .buttonStyle(.pressable)
            .accessibilityHint(Text(L.text("approval.open")))
        } extra: {
            if let card = approval.display?.card { ApprovalCardFacts(card: card, showsWarnings: approval.display?.purchase == nil) }
            PaymentPageButton(approval: approval) {}
            if approval.changesFile, let heldFiles {
                HeldFileChangeLink(store: heldFiles, approvalId: approval.id)
            }
            AllowancePicker(approval: approval, days: allowanceDays, selection: $allowFor)
        }
    }

    private var origin: String? {
        approval.display?.origin?.chatApp.map { L.format("approval.asked.in", $0) }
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
        Text(row.link.map(Self.shown) ?? row.value)
            .hmType(DesignTokens.TypeScale.secondary)
            .foregroundStyle(Color.hmText)
            .underline(row.link != nil)
    }

    private static func shown(_ link: URL) -> String {
        String(link.absoluteString.dropFirst("https://".count))
    }
}

extension BrowserLiveOpening {
    init?(takingOver approval: PendingApproval) {
        guard let handOver = approval.display?.handOver else { return nil }
        self.init(threadId: approval.intent.threadId, runId: approval.intent.runId, takeOver: true, spot: handOver.spot, card: approval.id)
    }

    init?(lookingAtPaymentOf approval: PendingApproval) {
        guard approval.display?.purchase != nil else { return nil }
        self.init(threadId: approval.intent.threadId, runId: approval.intent.runId, takeOver: false)
    }
}

struct HandOverCard: View {
    let approval: PendingApproval
    let busy: Bool
    let notice: String?
    let signIn: (() -> Void)?
    let takeOver: () -> Void
    let decline: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 4) {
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
            if let card = approval.display?.card { ApprovalCardFacts(card: card) }
            if let notice { FailureNote(notice) }
            VStack(spacing: 10) {
                if let signIn {
                    Button(L.text("handOver.signIn"), action: signIn)
                        .prominentButton()
                        .controlSize(.large)
                        .buttonSizing(.flexible)
                        .accessibilityIdentifier("handOver.signIn")
                }
                ButtonPair {
                    Group {
                        if signIn == nil {
                            Button(ApprovalWords.confirm(approval), action: takeOver)
                                .prominentButton()
                        } else {
                            Button(ApprovalWords.confirm(approval), action: takeOver)
                                .buttonStyle(.glass)
                        }
                    }
                    .accessibilityIdentifier("handOver.takeOver")
                } other: {
                    Button(ApprovalWords.decline(approval), action: decline)
                        .buttonStyle(.glass)
                        .accessibilityIdentifier("handOver.decline")
                }
            }
            .disabled(busy)
        }
        .himawariCard(padding: EdgeInsets(top: 18, leading: 18, bottom: 18, trailing: 18))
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
}

struct NavigationHeader: View {
    let title: Text
    let back: () -> Void

    var body: some View {
        SystemNavigationTitle(title)
    }
}

public struct ApprovalsView: View {
    let model: DeviceActionsModel
    let opening: HerOpening?
    let openThread: ((String) -> Void)?
    let close: () -> Void
    @State private var segment = 0
    @Environment(\.openBrowserLive) private var openBrowserLive
    @State private var opened: PendingApproval?
    @State private var revealed: HerOpening?

    public init(model: DeviceActionsModel, opening: HerOpening? = nil, openThread: ((String) -> Void)? = nil, close: @escaping () -> Void) {
        self.model = model
        self.opening = opening
        self.openThread = openThread
        self.close = close
    }

    public var body: some View {
        list
            .pageBackground()
            .navigationDestination(isPresented: Binding(get: { opened != nil }, set: { if !$0 { opened = nil } })) {
                if let opened {
                    ApprovalDetailView(model: model, approval: opened, openThread: openThread) { self.opened = nil }
                        .pageBackground()
                }
            }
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
        VStack(spacing: 12) {
            NavigationHeader(title: Text(L.text("approval.title")), back: close)
            SegmentPicker(
                selection: $segment,
                options: [(0, L.format("approval.segment.pending", model.waitingCount)), (1, L.text("approval.segment.handled"))]
            )
            .padding(.horizontal, 16)
            ScrollView {
                VStack(spacing: 12) {
                    if segment == 0 {
                        readState(model.pendingPhase, empty: nothingWaiting ? "approval.empty" : nil)
                        ForEach(model.pending) { approval in
                            if let opening = BrowserLiveOpening(takingOver: approval) {
                                HandOverCard(approval: approval, busy: model.busy.contains(approval.id), notice: model.notices[approval.id]?.text, signIn: nil) {
                                    if let openBrowserLive { openBrowserLive(opening) } else { openThread?(opening.threadId) }
                                } decline: {
                                    Task { await model.respond(approval, approved: false) }
                                }
                            } else if let macChrome = approval.display?.macChrome {
                                MacChromeCard(model: model, approval: approval, macChrome: macChrome)
                            } else {
                                ApprovalCard(approval: approval, allowanceDays: model.allowanceDays, busy: model.busy.contains(approval.id), notice: model.notices[approval.id]?.text, open: { open(approval) }) { approved, allowFor in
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
                    } else {
                        handled
                    }
                    ForEach(leftovers, id: \.self) { FailureNote($0) }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 40)
            }
            .scrollIndicators(.hidden)
            .refreshable {
                await model.refresh()
                await model.loadHandled()
            }
        }
    }

    private var leftovers: [String] {
        let texts = [model.problem].compactMap { $0 } + model.noticesWithoutRequest() + model.waiting.noticesWithoutCard
        return Set(texts).sorted()
    }

    private var nothingWaiting: Bool {
        model.pending.isEmpty && model.waiting.agents.isEmpty && model.waiting.projects.isEmpty
    }

    @ViewBuilder
    private func readState(_ phase: ReadPhase, empty: String?) -> some View {
        switch phase {
        case .failed:
            LoadFailedState(title: L.text(empty == nil ? "approval.partlyUnread" : "approval.unread")) { await model.tryAgain() }
        case .loading where empty != nil:
            ProgressView()
                .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.emptyMinHeight)
        case .loaded:
            if let empty {
                EmptyStateView(Text(L.text(empty)))
                    .frame(minHeight: DesignTokens.Size.emptyMinHeight)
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
            VStack(spacing: 0) {
                ForEach(Array(entries.enumerated()), id: \.element.id) { index, entry in
                    handledRow(entry)
                    if index < entries.count - 1 { RowSeparator() }
                }
            }
            .himawariCard(padding: EdgeInsets(top: 0, leading: 18, bottom: 0, trailing: 18))
        }
    }

    @ViewBuilder
    private func handledRow(_ entry: HandledEntry) -> some View {
        switch entry {
        case .approval(let approval):
            NavigationLink {
                ApprovalDetailView(model: model, approval: approval, openThread: openThread) { opened = nil }
                    .pageBackground()
            } label: {
                HandledRow(title: approval.title, outcome: L.text("approval.status.\(approval.status)"))
            }
            .buttonStyle(.automatic)
        case .batch(let batch):
            NavigationLink(value: HerPage.Page.handledBatch(batch)) {
                HandledRow(
                    title: M.agentSent(batch.name, batch.saved + batch.declined),
                    outcome: M.batchOutcome(saved: batch.saved, declined: batch.declined)
                )
            }
            .buttonStyle(.automatic)
        case .project(let project):
            NavigationLink(value: HerPage.Page.agent(project.connectionId)) {
                HandledRow(title: M.projectNotesHandled(project.projectName, project.connectionName), outcome: M.projectOutcome(project.approval))
            }
            .buttonStyle(.automatic)
        }
    }

    private func open(_ approval: PendingApproval) {
        opened = approval
    }
}

public struct InlineApprovalCard: View {
    let model: DeviceActionsModel
    let runId: String
    let openList: () -> Void
    let openSignIn: ((PendingApproval) -> Void)?
    @State private var detail: PendingApproval?
    @Environment(\.openBrowserLive) private var openBrowserLive

    public init(model: DeviceActionsModel, runId: String, openList: @escaping () -> Void, openSignIn: ((PendingApproval) -> Void)?) {
        self.model = model
        self.runId = runId
        self.openList = openList
        self.openSignIn = openSignIn
    }

    public var body: some View {
        Group {
            let waiting = model.pending.filter { $0.intent.runId == runId }
            if !waiting.isEmpty {
                VStack(spacing: 12) {
                    ForEach(waiting) { approval in
                        card(approval)
                    }
                }
            } else {
                VStack(alignment: .leading, spacing: 12) {
                    ForEach(model.noticesWithoutRequest(in: runId), id: \.self) { FailureNote($0) }
                    Button(L.text("approval.openList"), action: openList)
                        .buttonStyle(.bordered)
                }
            }
        }
        .task { await model.refresh() }
        .sheet(item: $detail) { approval in
            ApprovalDetailView(model: model, approval: approval, openThread: nil) { detail = nil }
                .roomOnMac()
        }
    }

    @ViewBuilder
    private func card(_ approval: PendingApproval) -> some View {
        if let opening = BrowserLiveOpening(takingOver: approval), let openBrowserLive {
            HandOverCard(approval: approval, busy: model.busy.contains(approval.id), notice: model.notices[approval.id]?.text, signIn: signInAction(approval)) {
                openBrowserLive(opening)
            } decline: {
                Task { await model.respond(approval, approved: false) }
            }
        } else if let macChrome = approval.display?.macChrome {
            MacChromeCard(model: model, approval: approval, macChrome: macChrome)
        } else {
            ApprovalCard(
                approval: approval,
                allowanceDays: model.allowanceDays,
                busy: model.busy.contains(approval.id),
                notice: model.notices[approval.id]?.text,
                open: { detail = approval }
            ) { approved, allowFor in
                Task { await model.respond(approval, approved: approved, allowFor: allowFor) }
            }
        }
    }

    private func signInAction(_ approval: PendingApproval) -> (() -> Void)? {
        guard approval.display?.handOver?.signIn != nil, let openSignIn else { return nil }
        return {
            BrowserSignInTrace.logger.notice("asked approval=\(approval.id, privacy: .public)")
            openSignIn(approval)
        }
    }
}

private enum BrowserSignInTrace {
    static let logger = Logger(subsystem: Bundle.main.bundleIdentifier ?? "himawari", category: "browser-sign-in")
}

public struct BrowserSignInPresentation: ViewModifier {
    let model: DeviceActionsModel?
    @Binding var approval: PendingApproval?

    public init(model: DeviceActionsModel?, approval: Binding<PendingApproval?>) {
        self.model = model
        _approval = approval
    }

    public func body(content: Content) -> some View {
        #if canImport(CryptoKit) && canImport(Security) && canImport(LocalAuthentication)
        content.sheet(item: $approval) { shown in
            if let model, let signIn = shown.display?.handOver?.signIn {
                BrowserSignInSheet(model: model, approval: shown, signIn: signIn) { approval = nil }
                    .roomOnMac()
                    .onAppear { BrowserSignInTrace.logger.notice("shown approval=\(shown.id, privacy: .public)") }
            }
        }
        .onChange(of: approval?.id) { _, wanted in
            BrowserSignInTrace.logger.notice("wanted approval=\(wanted ?? "none", privacy: .public)")
        }
        #else
        content
        #endif
    }
}

public struct ApprovalDetailView: View {
    let model: DeviceActionsModel
    private let shown: PendingApproval
    let openThread: ((String) -> Void)?
    let back: () -> Void
    @State private var allowFor: ApprovalAllowFor = .once
    @Environment(\.openBrowserLive) private var openBrowserLive
    @Environment(\.heldFileStore) private var heldFiles

    public init(model: DeviceActionsModel, approval: PendingApproval, openThread: ((String) -> Void)? = nil, back: @escaping () -> Void) {
        self.model = model
        shown = approval
        self.openThread = openThread
        self.back = back
    }

    private var approval: PendingApproval { model.pending.first { $0.id == shown.id } ?? shown }

    public var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            NavigationHeader(title: Text(""), back: back)
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    Text(approval.title)
                        .hmType(DesignTokens.TypeScale.emptyTitle)
                        .foregroundStyle(Color.hmText)
                        .padding(.horizontal, 4)
                    content
                    if approval.changesFile, let heldFiles {
                        HeldFileChangeLink(store: heldFiles, approvalId: approval.id)
                    }
                    VStack(spacing: 0) {
                        reasonRow
                        if let origin = approval.display?.origin {
                            RowSeparator()
                            originRow(origin)
                        }
                    }
                    .himawariCard(padding: EdgeInsets(top: 0, leading: 18, bottom: 0, trailing: 18))
                }
                .padding(.horizontal, 16)
            }
            .scrollIndicators(.hidden)
            if let notice = model.notices[approval.id] {
                FailureNote(notice.text)
                    .padding(.horizontal, 20)
            }
            let waiting = approval.status == ApprovalStatus.pending.rawValue && model.pending.contains { $0.id == approval.id }
            if waiting, let macChrome = approval.display?.macChrome {
                MacChromeActions(model: model, approval: approval, macChrome: macChrome, answered: back)
                    .padding(.horizontal, 16)
                    .padding(.bottom, 16)
            } else if waiting {
                VStack(spacing: DesignTokens.Allowance.actionsGap) {
                    if approval.display?.handOver == nil {
                        AllowancePicker(approval: approval, days: model.allowanceDays, selection: $allowFor)
                    }
                    ButtonPair {
                        if let opening = BrowserLiveOpening(takingOver: approval) {
                            Button(ApprovalWords.confirm(approval)) { takeOver(opening) }.prominentButton()
                        } else {
                            Button(ApprovalWords.confirm(approval)) { decide(true) }.prominentButton()
                        }
                    } other: {
                        Button(ApprovalWords.decline(approval)) { decide(false) }.buttonStyle(.glass)
                    }
                }
                .disabled(model.busy.contains(approval.id))
                .padding(.horizontal, 16)
                .padding(.bottom, 16)
            }
        }
        .pageBackground()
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
        let source = model.source(of: approval)
        let body = approval.display?.bodyPreview
        if source != nil || body != nil {
            VStack(alignment: .leading, spacing: 10) {
                if let source {
                    Text(source)
                        .hmType(DesignTokens.TypeScale.caption)
                        .foregroundStyle(Color.hmMuted)
                }
                if let card = approval.display?.card {
                    if approval.display?.handOver != nil, let body {
                        Text(body)
                            .hmType(DesignTokens.TypeScale.body)
                            .foregroundStyle(Color.hmText)
                    }
                    if let purchase = approval.display?.purchase {
                        PaymentHeadline(purchase: purchase, notices: [])
                    }
                    ApprovalCardFacts(card: card, showsWarnings: approval.display?.purchase == nil)
                    if model.pending.contains(where: { $0.id == approval.id }) {
                        PaymentPageButton(approval: approval, leave: back)
                    }
                    if !card.fields.isEmpty {
                        RowSeparator()
                        Text(L.text("approval.fields"))
                            .hmType(DesignTokens.TypeScale.caption)
                            .foregroundStyle(Color.hmMuted)
                        ApprovalRows(rows: card.fields)
                    }
                } else if let body {
                    Text(body)
                        .hmType(DesignTokens.TypeScale.body)
                        .foregroundStyle(Color.hmText)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .himawariCard(padding: EdgeInsets(top: 18, leading: 20, bottom: 18, trailing: 20))
        }
    }

    private var reasonRow: some View {
        let because = approval.display?.askedBecause
        let text = because?.ruleText.map { L.format("approval.why.rule", $0) } ?? L.text("approval.why.noRule")
        return infoRow(L.text("approval.why"), text, chevron: false)
    }

    @ViewBuilder
    private func originRow(_ origin: PendingApproval.Origin) -> some View {
        let text = [
            origin.threadTitle.map { L.format("approval.from.thread", $0) } ?? L.text("approval.from.unnamed"),
            origin.task.map { L.format("approval.from.task", $0) },
            origin.subthread.map { L.format("approval.from.subthread", $0) },
            origin.chatApp.map { L.format("approval.asked.in", $0) },
        ].compactMap { $0 }.joined(separator: " · ")
        if let openThread {
            Button { openThread(origin.threadId) } label: {
                infoRow(L.text("approval.from"), text, chevron: true)
            }
            .buttonStyle(.pressable)
        } else {
            infoRow(L.text("approval.from"), text, chevron: false)
        }
    }

    private func infoRow(_ title: String, _ detail: String, chevron: Bool) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .hmType(DesignTokens.TypeScale.body)
                    .foregroundStyle(Color.hmText)
                Text(detail)
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(Color.hmMuted)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if chevron {
                Icon(.chevronRight, size: DesignTokens.IconSize.chevron)
                    .foregroundStyle(Color.hmMuted)
            }
        }
        .frame(minHeight: DesignTokens.Size.rowMinHeight)
        .contentShape(Rectangle())
    }

    private func decide(_ approved: Bool) {
        Task {
            if await model.respond(approval, approved: approved, allowFor: approved ? allowFor : .once) { back() }
        }
    }
}

public struct DeviceAbilitiesSection: View {
    let model: DeviceActionsModel

    public init(model: DeviceActionsModel) {
        self.model = model
    }

    private var actions: [DevicePolicyEntry] { model.policy?.actions ?? [] }

    private var unmatchedActions: [DevicePolicyEntry] {
        let known = Set(model.permissions.map(\.id))
        return actions.filter { entry in model.permissionOfAction[entry.name].map { !known.contains($0) } ?? true }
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
            if !unmatchedActions.isEmpty {
                Section {
                    ForEach(unmatchedActions, id: \.id) { entry in
                        AbilityToggle(model: model, entry: entry)
                    }
                } header: {
                    Text(L.text("abilities.title")).foregroundStyle(Color.hmMuted)
                }
            }
            if let problem = model.problem {
                Text(problem)
                    .font(.footnote)
                    .foregroundStyle(Color.hmDanger)
                    .outsideRowCard()
            }
        }
        .task { await model.refresh() }
    }
}

struct PermissionAbilitiesPage: View {
    let model: DeviceActionsModel
    let permissionId: String
    @State private var primer: PermissionState?

    private var permission: PermissionState? { model.permissions.first { $0.id == permissionId } }

    private var entries: [DevicePolicyEntry] {
        (model.policy?.actions ?? []).filter { model.permissionOfAction[$0.name] == permissionId }
    }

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
                if !entries.isEmpty {
                    Section {
                        ForEach(entries, id: \.id) { entry in
                            AbilityToggle(model: model, entry: entry)
                        }
                    } header: {
                        Text(L.text("abilities.title")).foregroundStyle(Color.hmMuted)
                    }
                }
                if let problem = model.problem {
                    Text(problem)
                        .font(.footnote)
                        .foregroundStyle(Color.hmDanger)
                        .outsideRowCard()
                }
            }
        }
        .navigationTitle(permission?.name ?? "")
        .sheet(item: $primer) { shown in
            PermissionPrimerView(permission: model.permissions.first { $0.id == shown.id } ?? shown) {
                Task { await model.request(shown.id) }
            } close: {
                primer = nil
            }
            .presentationDetents([.medium, .large])
        }
    }
}

struct AbilityToggle: View {
    let model: DeviceActionsModel
    let entry: DevicePolicyEntry

    var body: some View {
        Toggle(isOn: Binding(
            get: { entry.allowed },
            set: { allowed in Task { await model.setAllowed(entry.name, allowed: allowed) } }
        )) {
            Text(entry.shownTitle).foregroundStyle(Color.hmText)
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
            case .notDetermined:
                Text(L.text("permission.next"))
                    .hmType(DesignTokens.TypeScale.secondary)
                    .foregroundStyle(Color.hmMuted)
            case .denied, .unavailable:
                Text(L.format("permission.where", permission.settingsPath))
                    .hmType(DesignTokens.TypeScale.secondary)
                    .foregroundStyle(Color.hmMuted)
            }
            Spacer(minLength: 0)
            switch permission.status {
            case .notDetermined:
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
        .padding(.horizontal, DesignTokens.Size.sheetPaddingHorizontal)
        .padding(.bottom, DesignTokens.Size.sheetPaddingBottom)
        .pageBackground()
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
