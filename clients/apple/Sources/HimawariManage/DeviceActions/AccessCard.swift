import AuthenticationServices
import HimawariCore
import HimawariDesign
import SwiftUI

struct AccessCard: View {
    var place = ConsentPlace.page
    let model: DeviceActionsModel
    let approval: PendingApproval

    var body: some View {
        ConsentFrame(place: place, notice: model.notices[approval.id]?.text) {
            ConsentHeadingRow(origin: approval.display?.origin?.chatApp.map { L.format("approval.asked.in", $0) }, opens: false) {
                Text(L.text("handOver.needsYou"))
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(Color.hmMuted)
                Text(approval.title)
                    .hmType(DesignTokens.TypeScale.navTitle)
                    .foregroundStyle(Color.hmText)
                    .accessibilityIdentifier("access.title")
                AccessWords(model: model, approval: approval)
            }
            .multilineTextAlignment(.leading)
        } extra: {
            EmptyView()
        } answers: {
            AccessAnswers(model: model, approval: approval)
        }
    }
}

struct AccessAnswers: View {
    let model: DeviceActionsModel
    let approval: PendingApproval

    var body: some View {
        if case .onDevice = model.accessPlace(approval) {
            decline
                .controlSize(.large)
                .buttonSizing(.flexible)
        } else {
            ButtonPair {
                AccessButton(model: model, approval: approval)
            } other: {
                decline
            }
        }
    }

    private var decline: some View {
        Button(ApprovalWords.decline(approval)) { Task { await model.drop(approval) } }
            .buttonStyle(.glass)
            .disabled(model.busy.contains(approval.id) || model.access.asking.contains(approval.id))
            .accessibilityIdentifier("access.decline")
    }
}

struct AccessWords: View {
    let model: DeviceActionsModel
    let approval: PendingApproval

    var body: some View {
        if let uses = approval.display?.bodyPreview { words(uses) }
        if let note = model.accessNote(approval) {
            words(note).accessibilityIdentifier("access.note")
        }
    }

    private func words(_ text: String) -> some View {
        Text(text)
            .hmType(DesignTokens.TypeScale.secondary)
            .foregroundStyle(Color.hmMuted)
            .fixedSize(horizontal: false, vertical: true)
    }
}

struct AccessButton: View {
    let model: DeviceActionsModel
    let approval: PendingApproval
    @State private var choosing = false
    @State private var client: AppClientRequest?
    @Environment(\.openURL) private var openURL
    @Environment(\.webAuthenticationSession) private var webAuthenticationSession

    var body: some View {
        switch model.accessPlace(approval) {
        case .onDevice:
            EmptyView()
        case .anywhere:
            button(ApprovalWords.confirm(approval), give)
        case .signIn:
            button(ApprovalWords.confirm(approval), signIn)
                .sheet(item: $client) { request in
                    if let connections = model.access.signIns?.connections {
                        AppClientPage(store: connections, request: request) { _ in
                            client = nil
                            Task { await model.settleConnectedElsewhere() }
                        }
                        .systemSheet(Text(approval.title)) { client = nil }
                        .roomOnMac()
                    }
                }
        case .here(.chooseFolder):
            button(L.text("access.chooseFolder")) { choosing = true }
                .fileImporter(isPresented: $choosing, allowedContentTypes: [.folder]) { result in
                    switch result {
                    case let .success(folder): Task { await model.chose(folder, for: approval) }
                    case let .failure(error): model.folderNotChosen(error, for: approval)
                    }
                }
        case let .here(.settings(page)):
            button(L.text("access.openSettings")) { leave(for: page ?? SystemSettings.appURL) }
        case let .here(.health(page)):
            button(L.text("access.openHealth")) { leave(for: page) }
        case .here(.turnOn):
            button(L.text("access.turnOn"), give)
        case .here(.systemAsks), .here(nil):
            button(ApprovalWords.confirm(approval), give)
        }
    }

    private func give() {
        Task { await model.give(approval) }
    }

    private func signIn() {
        let session = webAuthenticationSession
        Task { client = await model.signIn(for: approval) { try await session.returnFromSignIn($0, $1) } }
    }

    private func leave(for page: String) {
        guard let url = URL(string: page) else { return }
        model.leavesApp(for: approval)
        openURL(url)
    }

    private func button(_ label: String, _ act: @escaping () -> Void) -> some View {
        Button(label, action: act)
            .prominentButton()
            .disabled(model.busy.contains(approval.id) || model.access.asking.contains(approval.id))
            .accessibilityIdentifier("access.give")
    }
}

struct AccessLines: View {
    let lines: [AccessLine]

    var body: some View {
        ForEach(lines) { line in
            Label {
                Text(line.text)
            } icon: {
                Icon(line.icon, size: DesignTokens.IconSize.chevron)
            }
            .hmType(DesignTokens.TypeScale.secondary)
            .foregroundStyle(Color.hmMuted)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityIdentifier("access.line")
        }
    }
}
