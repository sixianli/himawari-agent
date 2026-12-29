import AuthenticationServices
import HimawariDesign
import SwiftUI

struct AppClientRequest: Hashable {
    let name: String
    let redirectUri: String
    let setup: AppClientSetup
}

struct OfferedAppsPage: View {
    let store: ConnectionsStore
    let connected: (String) -> Void
    let needsClient: (AppClientRequest) -> Void
    @Environment(\.webAuthenticationSession) private var webAuthenticationSession
    @State private var problem: ConnectionOutcome?
    @State private var tried = ""

    var body: some View {
        GroupedPage(M.connectionAdd) {
            if !store.offered.isEmpty {
                Section {
                    ForEach(store.offered) { app in
                        if app.name == GmailStore.source {
                            NavigationLink(value: HerPage.Page.gmail) { label(app) }
                        } else {
                            Button { connect(app) } label: { label(app) }
                                .disabled(store.connecting != nil)
                        }
                    }
                } footer: {
                    Text(M.connectionOfferedNote).foregroundStyle(Color.hmMuted)
                }
            }
            Section {
                NavigationLink(value: HerPage.Page.addAppByUrl) {
                    HerLinkLabel(title: M.connectionAddByUrl, icon: .world)
                }
            }
        }
        .refreshable { await store.load() }
        .task { await store.load() }
        .connectionProblem($problem, title: tried)
    }

    private func label(_ app: AppConnection) -> some View {
        HStack {
            Label {
                Text(app.title).foregroundStyle(Color.hmText)
            } icon: {
                AppLogo(light: app.logo?.light, dark: app.logo?.dark, fallback: app.name == GmailStore.source ? .mail : .apps)
            }
            Spacer()
            if store.connecting == app.name {
                ProgressView()
            }
        }
        .contentShape(Rectangle())
    }

    private func connect(_ app: AppConnection) {
        let session = webAuthenticationSession
        tried = app.title
        Task {
            let outcome = await store.connect(app.name) { try await session.returnFromSignIn($0, $1) }
            switch outcome {
            case .connected: connected(app.name)
            case .cancelled: break
            case .clientRequired(let redirectUri, let setup?):
                needsClient(AppClientRequest(name: app.name, redirectUri: redirectUri, setup: setup))
            default: problem = outcome
            }
        }
    }
}

struct AppClientPage: View {
    let store: ConnectionsStore
    let request: AppClientRequest
    let connected: (String) -> Void
    @Environment(\.webAuthenticationSession) private var webAuthenticationSession
    @State private var app: NewAppConnection
    @State private var copied = false
    @State private var failure: String?
    @State private var problem: ConnectionOutcome?

    init(store: ConnectionsStore, request: AppClientRequest, connected: @escaping (String) -> Void) {
        self.store = store
        self.request = request
        self.connected = connected
        _app = State(initialValue: NewAppConnection(serverUrl: request.setup.serverUrl))
    }

    var body: some View {
        GroupedPage(title) {
            Section {
                DetailText(M.connectionCallback, request.redirectUri)
                Button(copied ? M.agentConnectCopied : M.agentConnectCopy, action: copy)
                if let page = request.setup.page {
                    Link(M.connectionOpenSetup, destination: page)
                }
            } header: {
                Text(M.connectionStepSetup).foregroundStyle(Color.hmMuted)
            } footer: {
                Text(M.connectionSetupNote).foregroundStyle(Color.hmMuted)
            }
            Section {
                AppClientFields(app: $app)
                ConnectRow(title: M.connectionConnect(title), connecting: working, action: connect)
                    .disabled(working || !filled)
            } header: {
                Text(M.connectionStepFill).foregroundStyle(Color.hmMuted)
            } footer: {
                if let failure {
                    Text(failure).foregroundStyle(Color.hmDanger)
                }
            }
        }
        .connectionProblem($problem, title: title)
    }

    private var title: String { store.connection(named: request.name)?.title ?? request.name }

    private var working: Bool { store.adding || store.connecting != nil }

    private var filled: Bool {
        !app.clientId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && app.ready
    }

    private func copy() {
        SystemCopy.write(request.redirectUri)
        copied = true
    }

    private func connect() {
        failure = nil
        let session = webAuthenticationSession
        Task {
            guard case .added(let connection) = await store.add(app, reason: M.connectionConnect(title)) else {
                failure = M.connectionAddFailed
                return
            }
            let outcome = await store.connect(connection.name) { try await session.returnFromSignIn($0, $1) }
            switch outcome {
            case .connected: connected(connection.name)
            case .cancelled: break
            default: problem = outcome
            }
        }
    }
}
