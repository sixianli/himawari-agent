import HimawariDesign
import SwiftUI

struct ChatAppPage: View {
    let store: ChatAppsStore
    let name: String
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase
    @State private var values: [String: String] = [:]
    @State private var failure: String?
    @State private var disconnecting = false

    var body: some View {
        let detail = store.details[name]
        SettingsPage(title: detail?.title ?? store.apps.first { $0.name == name }?.title ?? name) {
            if let detail {
                if detail.connected {
                    connected(detail)
                } else {
                    setup(detail)
                }
                if detail.status != "not_connected" {
                    disconnectSection(detail)
                }
            } else if store.unreadable.contains(name) {
                EmptyStateView(Text(M.loadFailed)).frame(minHeight: DesignTokens.Size.emptyMinHeight)
            } else {
                ProgressView().frame(maxWidth: .infinity, minHeight: DesignTokens.Size.emptyMinHeight)
            }
        }
        .refreshable { await store.read(name) }
        .task(id: scenePhase) {
            if scenePhase == .active { await store.read(name) }
        }
        .confirmationDialog(M.connectionDisconnect(detail?.title ?? name), isPresented: $disconnecting, titleVisibility: .visible) {
            Button(M.chatAppDisconnect, role: .destructive, action: disconnect)
        } message: {
            Text(M.chatAppDisconnectNote)
        }
    }

    @ViewBuilder
    private func setup(_ detail: ChatAppDetail) -> some View {
        Section {
            if !detail.waitingForOwner, let page = URL(string: detail.setupUrl) {
                Button { openURL(page) } label: {
                    SettingsRow(icon: nil, title: M.chatAppOpenAccount, detail: M.chatAppOpenAccountDetail(detail.title), chevron: true)
                }
            }
            ForEach(detail.fields) { field in
                LabeledContent(field.title) {
                    if detail.waitingForOwner {
                        Text(M.chatAppPasted).foregroundStyle(Color.hmMuted)
                    } else {
                        entry(field)
                    }
                }
            }
        } header: {
            Text(M.chatAppOnce).foregroundStyle(Color.hmMuted)
        } footer: {
            if let warning = failure ?? warning(detail) {
                Text(warning).foregroundStyle(Color.hmDanger)
            } else {
                Text(M.chatAppKeysNote).foregroundStyle(Color.hmMuted)
            }
        }
        Button { startConnecting(detail) } label: {
            HStack(spacing: SL.rowGap) {
                if store.connecting { ProgressView() }
                Text(M.chatAppOpen(detail.title))
            }
            .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.pill)
        }
        .prominentButton(.bordered)
        .disabled(store.connecting || !(detail.waitingForOwner || ChatAppsStore.ready(detail, values: values)))
        .outsideRowCard()
    }

    @ViewBuilder
    private func entry(_ field: ChatAppDetail.Field) -> some View {
        let value = Binding(get: { values[field.name] ?? "" }, set: { values[field.name] = $0 })
        if field.secret {
            SecureField(field.title, text: value, prompt: Text(M.chatAppPaste))
        } else {
            TextField(field.title, text: value, prompt: Text(M.chatAppPaste))
                .autocorrectionDisabled()
                #if os(iOS)
                .textInputAutocapitalization(.never)
                #endif
        }
    }

    @ViewBuilder
    private func connected(_ detail: ChatAppDetail) -> some View {
        Section {
            SettingsRow(icon: nil, title: M.chatAppStatus, value: M.connectionConnected)
            if let left = detail.messagesLeft {
                SettingsRow(icon: nil, title: M.chatAppMessagesLeft, value: M.chatAppMessages(left))
            }
        } footer: {
            if let warning = failure ?? warning(detail) {
                Text(warning).foregroundStyle(Color.hmDanger)
            } else if detail.messagesLeft != nil {
                Text(M.chatAppMessagesNote(detail.title)).foregroundStyle(Color.hmMuted)
            }
        }
        if let chat = detail.openUrl.flatMap(URL.init(string:)) {
            Section {
                Button { openURL(chat) } label: {
                    SettingsRow(icon: nil, title: M.chatAppOpenChat, chevron: true)
                }
            }
        }
    }

    private func disconnectSection(_ detail: ChatAppDetail) -> some View {
        Section {
            Button(role: .destructive) { disconnecting = true } label: {
                Text(M.chatAppDisconnect).foregroundStyle(Color.hmDanger)
            }
            .disabled(store.connecting)
        } footer: {
            Text(M.chatAppDisconnectNote).foregroundStyle(Color.hmMuted)
        }
    }

    private func warning(_ detail: ChatAppDetail) -> String? {
        if detail.needsReconnect { return M.connectionExpired }
        return detail.notReceiving ? M.chatAppNotReceiving(detail.title) : nil
    }

    private func startConnecting(_ detail: ChatAppDetail) {
        failure = nil
        if detail.waitingForOwner {
            Task {
                await store.read(name)
                openChat(store.details[name])
            }
            return
        }
        Task {
            switch await store.connect(detail, values: values, reason: M.connectionConnect(detail.title)) {
            case .started(let app):
                values = [:]
                openChat(app)
            case .refusedCredentials: failure = M.chatAppRefused(detail.title)
            case .unreachable: failure = M.chatAppUnreachable(detail.title)
            case .failed: failure = M.connectionFailed(detail.title)
            }
        }
    }

    private func openChat(_ detail: ChatAppDetail?) {
        if let detail, detail.waitingForOwner, let chat = detail.openUrl.flatMap(URL.init(string:)) { openURL(chat) }
    }

    private func disconnect() {
        Task {
            do {
                try await store.disconnect(name)
                failure = nil
            } catch {
                failure = M.chatAppDisconnectFailed
            }
        }
    }
}
