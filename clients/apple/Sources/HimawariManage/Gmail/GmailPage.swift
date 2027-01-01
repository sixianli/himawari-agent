import AuthenticationServices
import HimawariCore
import HimawariDesign
import SwiftUI

struct GmailPage: View {
    let store: GmailStore
    let access: OwnerAccess?
    let reloadAccess: () async -> Void
    @Environment(\.webAuthenticationSession) private var webAuthenticationSession
    @State private var disconnecting = false
    @State private var problem: ConnectionOutcome?
    @State private var selected: GmailOverview.Account?

    var body: some View {
        GroupedPage(M.gmailTitle) {
            if let overview = store.overview, overview.dailyLimitReached, store.status != .disconnected {
                Section {
                    Text(M.gmailDailyLimit).foregroundStyle(Color.hmText)
                }
            }
            switch store.status {
            case .disconnected:
                Section {
                    connectRow(M.gmailConnect)
                } footer: {
                    Text(M.gmailConnectBody).foregroundStyle(Color.hmMuted)
                }
            case .connected(let account, let since, let lastRead):
                accountsSection(fallback: account, since: since)
                watchSection
                if access?.sends != true {
                    Section {
                        connectRow(M.gmailGrantSend)
                    } footer: {
                        Text(M.gmailSendDetail).foregroundStyle(Color.hmMuted)
                    }
                }
                if let lastRead {
                    Section {
                        DetailFact(M.gmailLastRead, M.relative(lastRead))
                    }
                }
                disconnectSection
            case .needsReconnect(let unreadSince):
                Section {
                    connectRow(M.gmailReconnect)
                } header: {
                    Text(M.gmailExpired).foregroundStyle(Color.hmMuted)
                } footer: {
                    if let unreadSince {
                        Text(M.gmailUnreadSince(unreadSince)).foregroundStyle(Color.hmDanger)
                    }
                }
                if !store.accounts.isEmpty { accountsSection(fallback: nil, since: nil) }
                disconnectSection
            case nil:
                EmptyView()
            }
        }
        .overlay {
            if store.status == nil {
                if store.phase == .loading {
                    ProgressView()
                } else {
                    EmptyStateView(Text(M.loadFailed))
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
            problem == .denied ? M.gmailDenied : problem == .unheard ? M.connectionUnheard("Gmail") : M.gmailFailed,
            isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } })
        ) {} message: {
            if let problem, let detail = M.connectionProblemDetail(problem, "Gmail") {
                Text(detail)
            }
        }
    }

    private func connectRow(_ title: String) -> some View {
        ConnectRow(title: title, connecting: store.connecting, action: connect)
    }

    private func accountsSection(fallback: String?, since: Date?) -> some View {
        let accounts = store.accounts
        return Section {
            if accounts.isEmpty {
                let address = fallback ?? M.gmailTitle
                let connected = since.map(M.gmailConnectedOn) ?? M.connectionConnected
                DetailFact(address, connected)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(M.gmailAccounts)
                    .accessibilityValue([address, connected].joined(separator: ", "))
            }
            ForEach(accounts, id: \.key) { account in
                Button { selected = account } label: {
                    HerActionLabel(title: account.account ?? M.gmailTitle, value: note(account, among: accounts.count))
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel(M.gmailAccounts)
                        .accessibilityValue([account.account ?? M.gmailTitle, note(account, among: accounts.count)].compactMap(\.self).joined(separator: ", "))
                }
                .rowButton()
            }
            if !accounts.isEmpty {
                ConnectRow(title: M.gmailAddAccount, connecting: false, action: connect)
                    .disabled(store.connecting)
            }
        } header: {
            Text(M.gmailAccounts).foregroundStyle(Color.hmMuted)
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

    private func note(_ account: GmailOverview.Account, among count: Int) -> String? {
        if account.status == "needs_reconnect" { return M.gmailAccountExpired }
        return account.isDefault && count > 1 ? M.gmailDefaultAccount : nil
    }

    @ViewBuilder private var watchSection: some View {
        if let watching = store.watching {
            Section {
                ServerSwitch(isOn: watching.on, change: setWatching) {
                    Text(M.gmailWatch).foregroundStyle(Color.hmText)
                }
            } footer: {
                Text(watching.on ? M.gmailWatchOn : M.gmailWatchOff).foregroundStyle(Color.hmMuted)
            }
        }
    }

    @ViewBuilder private var disconnectSection: some View {
        if store.accounts.count <= 1 {
            Section {
                Button(M.gmailDisconnect, role: .destructive) { disconnecting = true }
                    .foregroundStyle(Color.hmDanger)
                    .disabled(store.connecting)
            } footer: {
                Text(M.gmailDisconnectDetail).foregroundStyle(Color.hmMuted)
            }
        }
    }

    private func setWatching(_ on: Bool) async {
        do {
            try await store.setWatching(on, reason: on ? M.gmailWatchStart : M.gmailWatchStop)
        } catch {
            problem = .failed
        }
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
            if outcome == .connected { await reloadAccess() }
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
