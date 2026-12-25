import HimawariCore
import HimawariDesign
import SwiftUI

public extension MailboxStore {
    convenience init(api: DeviceAPI, confirmKey: DeviceKeySigner) {
        self.init(gateway: ManageGateway(transport: SignedDeviceTransport(http: api.http, confirmKey: confirmKey)))
    }
}

public struct ReadLettersSheet: View {
    private let store: MailboxStore
    private let mailIds: [String]
    @Environment(\.dismiss) private var dismiss

    public init(store: MailboxStore, mailIds: [String]) {
        self.store = store
        self.mailIds = mailIds
    }

    public var body: some View {
        NavigationStack {
            if mailIds.count == 1 {
                MailboxLetterPage(store: store, mailId: mailIds[0], close: { dismiss() })
            } else {
                list
            }
        }
    }

    private var list: some View {
        SettingsPage(title: M.mailboxReceived, close: { dismiss() }) {
            SettingsGroup(label: nil) {
                ForEach(mailIds, id: \.self) { mailId in
                    NavigationLink(value: mailId) { row(mailId) }
                        .accessibilityIdentifier("read-letter-\(mailId)")
                }
            }
        }
        .task {
            for mailId in mailIds { await store.loadLetter(mailId) }
        }
        .navigationDestination(for: String.self) { MailboxLetterPage(store: store, mailId: $0) }
    }

    @ViewBuilder
    private func row(_ mailId: String) -> some View {
        switch store.letter(mailId) {
        case .loading:
            ProgressView()
        case .failed:
            Text(M.mailboxLetterFailed).foregroundStyle(Color.hmMuted)
        case let .loaded(letter):
            MailboxMailLabel(title: letter.mail.subject, detail: M.mailboxSender(letter.mail.sender), at: letter.mail.receivedAt)
        }
    }
}
