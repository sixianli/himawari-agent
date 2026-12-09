import AuthenticationServices
import HimawariDesign
import SwiftUI

struct GmailPage: View {
    let store: GmailStore
    let back: () -> Void
    @Environment(\.webAuthenticationSession) private var webAuthenticationSession
    @State private var disconnecting = false
    @State private var problem: ConnectionOutcome?
    @State private var selected: GmailOverview.Account?

    var body: some View {
        SettingsPage(title: M.gmailTitle) {
            if let overview = store.overview, overview.dailyLimitReached, store.status != .disconnected {
                note(M.gmailDailyLimit)
            }
            switch store.status {
            case .disconnected:
                SettingsGroup(label: nil) {
                    SettingsRow(icon: nil, title: M.gmailConnectTitle, detail: M.gmailConnectBody)
                }
                connectButton(M.gmailConnect)
            case .connected(let account, let since, let lastRead):
                if store.accounts.isEmpty {
                    SettingsGroup(label: nil) {
                        SettingsRow(icon: nil, title: account ?? M.gmailTitle, detail: since.map(M.gmailConnectedOn))
                        if let lastRead {
                            SettingsRow(icon: nil, title: M.gmailLastRead, value: M.relative(lastRead))
                        }
                    }
                } else {
                    accountsGroup
                    if let lastRead {
                        SettingsGroup(label: nil) {
                            SettingsRow(icon: nil, title: M.gmailLastRead, value: M.relative(lastRead))
                        }
                    }
                }
                watchGroup
                SettingsGroup(label: nil) {
                    SettingsRow(icon: nil, title: M.gmailSend, detail: M.gmailSendDetail)
                }
                connectButton(M.gmailGrantSend)
                addAccountButton
                disconnectButton
            case .needsReconnect(let unreadSince):
                if !store.accounts.isEmpty { accountsGroup }
                SettingsGroup(label: nil) {
                    SettingsRow(icon: nil, title: M.gmailExpired, warning: unreadSince.map(M.gmailUnreadSince))
                }
                connectButton(M.gmailReconnect)
                addAccountButton
                disconnectButton
            case nil:
                if store.phase == .loading {
                    ProgressView().frame(maxWidth: .infinity, minHeight: DesignTokens.Size.emptyMinHeight)
                } else {
                    EmptyStateView(Text(M.loadFailed)).frame(minHeight: DesignTokens.Size.emptyMinHeight)
                }
            }
        }
        .refreshable { await store.load() }
        .task { await store.load() }
        .confirmationDialog(M.gmailDisconnect, isPresented: $disconnecting, titleVisibility: .visible) {
            Button(M.gmailDisconnect, role: .destructive, action: disconnect)
        } message: {
            Text(M.gmailDisconnectDetail)
        }
        .alert(
            problem == .denied ? M.gmailDenied : M.gmailFailed,
            isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } })
        ) {} message: {
            if let problem, let detail = M.connectionProblemDetail(problem, "Gmail") {
                Text(detail)
            }
        }
    }

    private func connectButton(_ title: String) -> some View {
        Button(action: connect) {
            HStack(spacing: SL.rowGap) {
                if store.connecting { ProgressView() }
                Text(title)
            }
            .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.pill)
        }
        .buttonStyle(.borderedProminent)
        .disabled(store.connecting)
        .outsideRowCard()
    }

    @ViewBuilder private var accountsGroup: some View {
        let accounts = store.accounts
        SettingsGroup(label: M.gmailAccounts) {
            ForEach(accounts, id: \.key) { account in
                Button { selected = account } label: {
                    SettingsRow(
                        icon: nil,
                        title: account.account ?? M.gmailTitle,
                        detail: account.isDefault && accounts.count > 1 ? M.gmailDefaultAccount : nil,
                        warning: account.status == "needs_reconnect" ? M.gmailAccountExpired : nil,
                        chevron: true)
                }
            }
        }
            .confirmationDialog(
                selected?.account ?? M.gmailTitle,
                isPresented: Binding(get: { selected != nil }, set: { if !$0 { selected = nil } }),
                titleVisibility: .visible,
                presenting: selected
            ) { account in
                if account.status == "needs_reconnect" {
                    Button(M.gmailReconnect, action: connect)
                }
                if !account.isDefault && account.status == "connected" {
                    Button(M.gmailMakeDefault) { makeDefault(account) }
                }
                Button(M.gmailDisconnectAccount, role: .destructive) { disconnectAccount(account) }
            } message: { _ in
                Text(M.gmailDisconnectDetail)
            }
    }

    @ViewBuilder private var addAccountButton: some View {
        if !store.accounts.isEmpty { connectButton(M.gmailAddAccount) }
    }

    @ViewBuilder private var watchGroup: some View {
        if let watching = store.watching {
            SettingsGroup(label: nil) {
                SettingsRow(
                    icon: nil,
                    title: M.gmailWatch,
                    detail: watching.on ? M.gmailWatchOn : M.gmailWatchOff,
                    switchState: Binding(get: { watching.on }, set: { on in setWatching(on) }))
            }
        }
    }

    private func setWatching(_ on: Bool) {
        Task {
            do {
                try await store.setWatching(on, reason: on ? M.gmailWatchStart : M.gmailWatchStop)
            } catch {
                problem = .failed
            }
        }
    }

    @ViewBuilder private var disconnectButton: some View {
        if store.accounts.count <= 1 {
            DestructiveRow(title: M.gmailDisconnect) { disconnecting = true }
                .disabled(store.connecting)
        }
    }

    private func note(_ text: String) -> some View {
        Text(text)
            .hmType(DesignTokens.TypeScale.caption)
            .foregroundStyle(Color.hmMuted)
            .padding(.horizontal, SL.groupLabelPadding)
            .outsideRowCard()
    }

    private func connect() {
        let session = webAuthenticationSession
        Task {
            let outcome = await store.connect { page, scheme in
                do {
                    return try await session.authenticate(using: page, callback: .customScheme(scheme), additionalHeaderFields: [:])
                } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
                    return nil
                }
            }
            if outcome != .connected && outcome != .cancelled { problem = outcome }
        }
    }

    private func makeDefault(_ account: GmailOverview.Account) {
        Task {
            do {
                try await store.makeDefault(account.key, reason: M.gmailMakeDefault)
            } catch {
                problem = .failed
            }
        }
    }

    private func disconnectAccount(_ account: GmailOverview.Account) {
        Task {
            do {
                try await store.disconnectAccount(account.key, reason: M.gmailDisconnectAccount)
            } catch {
                problem = .failed
            }
        }
    }

    private func disconnect() {
        Task {
            do {
                try await store.disconnect(reason: M.gmailDisconnect)
            } catch {
                problem = .failed
            }
        }
    }
}
