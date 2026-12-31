import HimawariDesign
import SwiftUI

struct AddAppConnectionPage: View {
    let store: ConnectionsStore
    let added: (AppConnection) -> Void
    let back: () -> Void
    @State private var app: NewAppConnection
    @State private var failure: String?
    @State private var advanced = false

    init(store: ConnectionsStore, starting: NewAppConnection = NewAppConnection(), added: @escaping (AppConnection) -> Void, back: @escaping () -> Void) {
        self.store = store
        self.added = added
        self.back = back
        _app = State(initialValue: starting)
    }

    var body: some View {
        SettingsPage(title: M.connectionAddByUrl) {
            Section {
                LabeledContent(M.connectionAddAddress) {
                    TextField(M.connectionAddAddress, text: $app.serverUrl, prompt: Text(verbatim: "https://"))
                        #if os(iOS)
                        .keyboardType(.URL)
                        .textContentType(.URL)
                        .textInputAutocapitalization(.never)
                        #endif
                        .autocorrectionDisabled()
                }
                LabeledContent(M.connectionAddName) {
                    TextField(M.connectionAddName, text: $app.title, prompt: Text(M.connectionAddNamePrompt))
                        .autocorrectionDisabled()
                }
            } footer: {
                if let failure {
                    Text(failure).foregroundStyle(Color.hmDanger)
                } else {
                    Text(M.connectionAddWarning)
                }
            }
            Section {
                DisclosureGroup(M.connectionAddAdvanced, isExpanded: $advanced) {
                    AppClientFields(app: $app, prompt: M.connectionAddNamePrompt)
                }
            } footer: {
                if advanced {
                    Text(M.connectionAddAdvancedNote).foregroundStyle(Color.hmMuted)
                }
            }
        }
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                if store.adding {
                    ProgressView()
                } else {
                    Button(M.connectionAddButton, action: add)
                        .disabled(!app.ready)
                }
            }
        }
    }

    private func add() {
        failure = nil
        Task {
            switch await store.add(app, reason: M.connectionAddReason) {
            case .added(let connection):
                app.clientSecret = ""
                added(connection)
            case .invalidAddress:
                failure = M.connectionAddInvalid
            case .unreachable:
                failure = M.connectionAddUnreachable
            case .failed:
                failure = M.connectionAddFailed
            }
        }
    }
}

struct AppClientFields: View {
    @Binding var app: NewAppConnection
    var prompt = ""

    var body: some View {
        LabeledContent(M.connectionAddClientId) {
            TextField(M.connectionAddClientId, text: $app.clientId, prompt: Text(prompt))
                .autocorrectionDisabled()
                #if os(iOS)
                .textInputAutocapitalization(.never)
                #endif
        }
        LabeledContent(M.connectionAddClientSecret) {
            SecureField(M.connectionAddClientSecret, text: $app.clientSecret, prompt: Text(prompt))
        }
    }
}
