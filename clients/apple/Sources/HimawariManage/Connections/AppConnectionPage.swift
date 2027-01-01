import AuthenticationServices
import HimawariCore
import HimawariDesign
import SwiftUI

struct AppConnectionPage: View {
    let store: ConnectionsStore
    let name: String
    let back: () -> Void
    @Environment(\.webAuthenticationSession) private var webAuthenticationSession
    @State private var disconnecting = false
    @State private var removing = false
    @State private var problem: ConnectionOutcome?

    var body: some View {
        let connection = store.connection(named: name)
        let title = connection?.title ?? name
        GroupedPage(title) {
            switch connection?.status {
            case "connected":
                Section {
                    DetailFact(M.connectionState, connection?.access.flatMap(M.access) ?? M.connectionConnected)
                    if let account = connection?.account {
                        DetailFact(M.connectionAccount, account)
                    }
                    if let since = connection?.connectedAt.flatMap(Timestamp.parse) {
                        DetailFact(M.connectionSince, M.pairedDay(since))
                    }
                } footer: {
                    about(connection, title: title)
                }
                disconnectSection(title)
                removeSection(connection, title: title)
            case "needs_reconnect":
                Section {
                    ConnectRow(title: M.gmailReconnect, connecting: store.connecting == name, action: connect)
                        .disabled(store.connecting != nil)
                } header: {
                    Text(M.connectionExpired).foregroundStyle(Color.hmMuted)
                }
                disconnectSection(title)
                removeSection(connection, title: title)
            case .some:
                Section {
                    ConnectRow(title: M.connectionConnect(title), connecting: store.connecting == name, action: connect)
                        .disabled(store.connecting != nil)
                } footer: {
                    about(connection, title: title)
                }
                removeSection(connection, title: title)
            case nil:
                EmptyView()
            }
        }
        .overlay {
            if connection == nil {
                if store.phase == .loading {
                    ProgressView()
                } else {
                    EmptyStateView(Text(M.loadFailed))
                }
            }
        }
        .refreshable { await store.load() }
        .confirmationDialog(M.connectionDisconnect(title), isPresented: $disconnecting, titleVisibility: .visible) {
            Button(M.connectionDisconnect(title), role: .destructive, action: disconnect)
        } message: {
            Text(M.connectionDisconnectDetail)
        }
        .confirmationDialog(M.connectionRemove(title), isPresented: $removing, titleVisibility: .visible) {
            Button(M.connectionRemove(title), role: .destructive, action: remove)
        } message: {
            Text(M.connectionRemoveDetail)
        }
        .connectionProblem($problem, title: title)
    }

    private func about(_ connection: AppConnection?, title: String) -> some View {
        Text(connection?.added == true ? M.connectionAddedAbout(title) : M.connectionAbout(title))
            .foregroundStyle(Color.hmMuted)
    }

    @ViewBuilder
    private func removeSection(_ connection: AppConnection?, title: String) -> some View {
        if connection?.added == true {
            Section {
                Button(M.connectionRemove(title), role: .destructive) { removing = true }
                    .foregroundStyle(Color.hmDanger)
                    .disabled(store.connecting != nil)
            } footer: {
                Text(M.connectionRemoveDetail).foregroundStyle(Color.hmMuted)
            }
        }
    }

    private func disconnectSection(_ title: String) -> some View {
        Section {
            Button(M.connectionDisconnect(title), role: .destructive) { disconnecting = true }
                .foregroundStyle(Color.hmDanger)
                .disabled(store.connecting != nil)
        } footer: {
            Text(M.connectionDisconnectDetail).foregroundStyle(Color.hmMuted)
        }
    }

    private func connect() {
        let session = webAuthenticationSession
        Task {
            let outcome = await store.connect(name) { try await session.returnFromSignIn($0, $1) }
            switch outcome {
            case .connected, .cancelled: break
            default: problem = outcome
            }
        }
    }

    private func remove() {
        Task {
            do {
                try await store.remove(name)
                back()
            } catch {
                problem = .failed
            }
        }
    }

    private func disconnect() {
        Task {
            do {
                try await store.disconnect(name)
            } catch {
                problem = .failed
            }
        }
    }
}

private struct ConnectionProblemAlert: ViewModifier {
    @Binding var problem: ConnectionOutcome?
    let title: String

    func body(content: Content) -> some View {
        content.alert(
            heading,
            isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } })
        ) {} message: {
            if case .clientRequired(let redirectUri, _) = problem {
                Text(M.connectionClientRequiredDetail(title, redirectUri))
            } else if let problem, let detail = M.connectionProblemDetail(problem, title) {
                Text(detail)
            }
        }
    }

    private var heading: String {
        switch problem {
        case .denied: M.connectionDenied(title)
        case .unheard: M.connectionUnheard(title)
        case .clientRequired: M.connectionClientRequired(title)
        default: M.connectionFailed(title)
        }
    }
}

extension View {
    func connectionProblem(_ problem: Binding<ConnectionOutcome?>, title: String) -> some View {
        modifier(ConnectionProblemAlert(problem: problem, title: title))
    }
}
