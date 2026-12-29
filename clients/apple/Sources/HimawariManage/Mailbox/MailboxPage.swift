import HimawariCore
import HimawariDesign
import SwiftUI

struct MailboxPage: View {
    let store: MailboxStore
    @State private var copied = false

    var body: some View {
        SettingsPage(title: M.mailboxTitle) {
            if let mailbox = store.mailbox {
                address(mailbox)
                lists(mailbox)
                power(mailbox)
            } else if store.phase == .failed {
                Section {
                    LoadFailedState(title: M.mailboxLoadFailed) { await store.load() }
                }
            }
        }
        .refreshable { await store.load() }
        .task { await store.load() }
        .alert(M.mailboxChangeFailed, isPresented: Binding(get: { store.failedChange }, set: { store.failedChange = $0 })) {}
    }

    private func address(_ mailbox: Mailbox) -> some View {
        Section {
            Text(mailbox.address)
                .hmType(SL.rowValue)
                .foregroundStyle(Color.hmText)
                .textSelection(.enabled)
                .accessibilityLabel(M.mailboxAddress)
                .accessibilityValue(mailbox.address)
                .accessibilityIdentifier("mailbox-address")
            Button(copied ? M.mailboxCopied : M.mailboxCopy) { copy(mailbox.address) }
                .accessibilityIdentifier("mailbox-copy")
            #if os(iOS)
            SaveMailboxContactRow(address: mailbox.address)
            #endif
        } footer: {
            #if os(iOS)
            Text(M.mailboxSaveContactNote).foregroundStyle(Color.hmMuted)
            #endif
        }
    }

    private func lists(_ mailbox: Mailbox) -> some View {
        SettingsGroup(label: nil) {
            NavigationLink(value: HerPage.Page.mailboxReceived) {
                Text(M.mailboxReceived).foregroundStyle(Color.hmText)
            }
            if mailbox.signature != nil {
                NavigationLink(value: HerPage.Page.mailboxSent) {
                    Text(M.mailboxSent).foregroundStyle(Color.hmText)
                }
            }
            if mailbox.accounts != nil {
                NavigationLink(value: HerPage.Page.mailboxAccounts) {
                    Text(M.mailboxAccounts).foregroundStyle(Color.hmText)
                }
            }
            NavigationLink(value: HerPage.Page.mailboxOwners) {
                MailboxFact(title: M.mailboxOwners, value: mailbox.ownerMailboxes.count.formatted())
            }
            if mailbox.signature != nil {
                NavigationLink(value: HerPage.Page.mailboxSignature) {
                    Text(M.mailboxSignature).foregroundStyle(Color.hmText)
                }
            }
            if let expires = mailbox.domainExpiresAt {
                MailboxFact(title: M.mailboxDomainExpiry(mailbox.domain), value: SystemDate.day(expires))
            }
        }
    }

    private func power(_ mailbox: Mailbox) -> some View {
        Section {
            Button(role: mailbox.paused ? nil : .destructive) {
                Task { await store.setPaused(!mailbox.paused) }
            } label: {
                Text(mailbox.paused ? M.mailboxTurnOn : M.mailboxTurnOff)
                    .foregroundStyle(mailbox.paused ? Color.hmText : Color.hmDanger)
            }
            .disabled(store.changing)
            .accessibilityIdentifier("mailbox-power")
        } footer: {
            if mailbox.paused {
                Text(mailbox.signature == nil ? M.mailboxPausedNote : M.mailboxPausedBothNote).foregroundStyle(Color.hmMuted)
            }
        }
    }

    private func copy(_ address: String) {
        SystemCopy.write(address)
        copied = true
    }
}

struct MailboxListPage: View {
    let store: MailboxStore
    let direction: MailboxDirection
    var now: () -> Date = Date.init

    private var listing: MailboxStore.Listing { store.listing(direction) }

    var body: some View {
        SettingsPage(title: M.mailboxList(direction)) {
            if listing.mails.isEmpty {
                empty
            } else {
                SettingsGroup(label: nil) {
                    ForEach(listing.mails) { row($0) }
                }
            }
            if listing.more != nil {
                Section {
                    Button(M.doneActionsLoadMore) { Task { await store.loadMoreMails(direction) } }
                        .frame(maxWidth: .infinity)
                        .disabled(listing.loadingMore)
                }
            }
        }
        .refreshable { await store.loadMails(direction) }
        .task { await store.loadMails(direction) }
    }

    @ViewBuilder
    private var empty: some View {
        switch listing.phase {
        case .loading:
            EmptyView()
        case .failed, .unsupported:
            Section {
                LoadFailedState(title: M.mailboxLoadFailed) { await store.loadMails(direction) }
            }
        case .loaded:
            Section {
                switch direction {
                case .received: EmptyState(title: M.mailboxReceivedEmpty, systemImage: "envelope", detail: M.mailboxReceivedEmptyDetail)
                case .sent: EmptyState(title: M.mailboxSentEmpty, systemImage: "paperplane", detail: M.mailboxSentEmptyDetail)
                }
            }
        }
    }

    private func row(_ mail: MailboxMail) -> some View {
        NavigationLink(value: HerPage.Page.mailboxLetter(mail.mailId)) {
            MailboxMailLabel(title: mail.subject, detail: direction == .sent ? mail.to : M.mailboxSender(mail.sender), at: mail.receivedAt, now: now)
        }
        .accessibilityIdentifier("mailbox-mail-\(mail.mailId)")
    }
}

struct MailboxMailLabel: View {
    let title: String?
    let detail: String
    let at: Date
    var now: () -> Date = Date.init

    var body: some View {
        VStack(alignment: .leading, spacing: SL.rowTextGap) {
            Text(title ?? M.mailboxNoSubject)
                .hmType(SL.rowValue)
                .foregroundStyle(Color.hmText)
                .fixedSize(horizontal: false, vertical: true)
            Text(detail + " · " + M.dayAndTime(at, now: now()))
                .hmType(DesignTokens.TypeScale.caption)
                .foregroundStyle(Color.hmMuted)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct MailboxLetterPage: View {
    let store: MailboxStore
    let mailId: String
    var close: (() -> Void)?
    var now: () -> Date = Date.init

    var body: some View {
        SettingsPage(title: title, close: close) {
            switch store.letter(mailId) {
            case .loading:
                EmptyView()
            case .failed:
                Section {
                    LoadFailedState(title: M.mailboxLetterFailed) { await store.loadLetter(mailId) }
                }
            case let .loaded(letter):
                heading(letter)
                facts(letter)
                text(letter)
                files(letter)
            }
        }
        .task { await store.loadLetter(mailId) }
    }

    private var title: String {
        guard case let .loaded(letter) = store.letter(mailId) else { return "" }
        return M.mailboxList(letter.mail.sender == .himawari ? .sent : .received)
    }

    private func heading(_ letter: MailboxLetter) -> some View {
        Text(letter.mail.subject ?? M.mailboxNoSubject)
            .font(.title2.weight(.semibold))
            .foregroundStyle(Color.hmText)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityAddTraits(.isHeader)
            .padding(.horizontal, SL.groupLabelPadding)
            .outsideRowCard()
    }

    private func facts(_ letter: MailboxLetter) -> some View {
        SettingsGroup(label: nil) {
            if letter.mail.sender == .himawari {
                MailboxFact(title: M.mailboxSentTo, value: letter.mail.to)
                MailboxFact(title: M.mailboxSentFrom, value: M.mailboxTitle)
            } else {
                if letter.mail.sender != .delivery {
                    if let from = letter.mail.from { MailboxFact(title: M.mailboxFrom, value: from) }
                    MailboxFact(title: M.mailboxKnownAs, value: M.mailboxSender(letter.mail.sender))
                }
                MailboxFact(title: M.mailboxTo, value: letter.mail.to)
            }
            MailboxFact(title: M.mailboxWhen, value: M.dayAndTime(letter.mail.receivedAt, now: now()))
        }
    }

    private func text(_ letter: MailboxLetter) -> some View {
        Section {
            if let text = letter.text {
                ForEach(Array(MailboxLetter.pieces(text).enumerated()), id: \.offset) { _, piece in
                    Text(piece)
                        .hmType(SL.rowValue)
                        .foregroundStyle(Color.hmText)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                        .listRowSeparator(.hidden)
                }
            } else {
                Text(M.mailboxNoText).foregroundStyle(Color.hmMuted)
            }
        } footer: {
            VStack(alignment: .leading, spacing: SL.groupGap) {
                if !letter.complete { Text(M.mailboxIncomplete) }
                if let note = Self.note(letter.mail.sender) { Text(note) }
            }
            .foregroundStyle(Color.hmMuted)
        }
    }

    static func note(_ sender: MailboxMail.Sender) -> String? {
        switch sender {
        case .owner: M.mailboxApprovalNote
        case .other: M.mailboxImagesNote
        case .site, .himawari, .delivery: nil
        }
    }

    @ViewBuilder
    private func files(_ letter: MailboxLetter) -> some View {
        if !letter.files.isEmpty {
            SettingsGroup(label: M.mailboxFiles) {
                ForEach(Array(letter.files.enumerated()), id: \.offset) { _, file in
                    MailboxFact(title: file.name, value: M.mailboxFileSize(file.bytes))
                }
            }
        }
    }
}

struct MailboxOwnersPage: View {
    let store: MailboxStore

    var body: some View {
        SettingsPage(title: M.mailboxOwners) {
            if let owners = store.mailbox?.ownerMailboxes, !owners.isEmpty {
                Section {
                    ForEach(owners) { owner in
                        VStack(alignment: .leading, spacing: SL.rowTextGap) {
                            Text(owner.address)
                                .foregroundStyle(Color.hmText)
                                .accessibilityLabel(M.mailboxAddress)
                                .accessibilityValue(owner.address)
                            Text(M.mailboxOwnerConnected).font(.footnote).foregroundStyle(Color.hmMuted)
                        }
                    }
                } footer: {
                    Text(M.mailboxOwnersNote).foregroundStyle(Color.hmMuted)
                }
            } else {
                Section {
                    EmptyState(title: M.mailboxOwnersEmpty, systemImage: "envelope", detail: M.mailboxOwnersEmptyDetail)
                } footer: {
                    Text(M.mailboxOwnersNote).foregroundStyle(Color.hmMuted)
                }
            }
        }
    }
}

struct MailboxAccountsPage: View {
    let store: MailboxStore

    var body: some View {
        SettingsPage(title: M.mailboxAccounts) {
            if let accounts = store.mailbox?.accounts, !accounts.isEmpty {
                Section {
                    ForEach(accounts) { account in
                        NavigationLink(value: HerPage.Page.mailboxAccount(account.address)) {
                            if account.closed {
                                MailboxFact(title: account.site, value: M.mailboxAccountClosed)
                            } else {
                                Text(account.site).foregroundStyle(Color.hmText)
                            }
                        }
                        .accessibilityIdentifier("mailbox-account-\(account.site)")
                    }
                } footer: {
                    Text(M.mailboxAccountsNote).foregroundStyle(Color.hmMuted)
                }
            } else {
                Section {
                    EmptyState(title: M.mailboxAccountsEmpty, systemImage: "globe", detail: M.mailboxAccountsEmptyDetail)
                }
            }
        }
        .refreshable { await store.load() }
        .task { await store.load() }
    }
}

struct MailboxAccountPage: View {
    let store: MailboxStore
    let address: String

    var body: some View {
        SettingsPage(title: store.account(address)?.site ?? "") {
            if let account = store.account(address) {
                SettingsGroup(label: nil) {
                    MailboxFact(title: M.mailboxAccountAddress, value: account.address)
                        .textSelection(.enabled)
                    if account.passwordKept {
                        MailboxFact(title: M.mailboxAccountPassword, value: M.mailboxAccountPasswordKept)
                    }
                }
                power(account)
            }
        }
        .alert(M.mailboxChangeFailed, isPresented: Binding(get: { store.failedChange }, set: { store.failedChange = $0 })) {}
    }

    private func power(_ account: Mailbox.Account) -> some View {
        Section {
            Button(role: account.closed ? nil : .destructive) {
                Task { await store.setAccountClosed(account.address, !account.closed) }
            } label: {
                Text(account.closed ? M.mailboxAccountOpen : M.mailboxAccountClose)
                    .foregroundStyle(account.closed ? Color.hmText : Color.hmDanger)
            }
            .disabled(store.changing)
            .accessibilityIdentifier("mailbox-account-power")
        } footer: {
            Text(account.closed ? M.mailboxAccountClosedNote : M.mailboxAccountOpenNote).foregroundStyle(Color.hmMuted)
        }
    }
}

struct MailboxSignaturePage: View {
    let store: MailboxStore
    @State private var draft = ""
    @State private var saving = false
    @State private var failed = false

    private var signature: Mailbox.Signature? { store.mailbox?.signature }

    var body: some View {
        SettingsPage(title: M.mailboxSignature) {
            if let signature {
                Section {
                    Text(signature.line)
                        .hmType(SL.rowValue)
                        .foregroundStyle(Color.hmText)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("mailbox-signature-line")
                }
                Section {
                    LabeledContent {
                        TextField(M.mailboxOnBehalfOf, text: $draft)
                            .foregroundStyle(Color.hmText)
                            .multilineTextAlignment(.trailing)
                            .submitLabel(.done)
                            .onSubmit(save)
                            .disabled(saving)
                            .onChange(of: draft) { _, value in
                                if value.count > MailboxStore.nameLimit { draft = String(value.prefix(MailboxStore.nameLimit)) }
                            }
                            .accessibilityIdentifier("mailbox-signature-name")
                    } label: {
                        Text(M.mailboxOnBehalfOf).foregroundStyle(Color.hmText)
                    }
                } footer: {
                    Text(M.mailboxSignatureNote).foregroundStyle(Color.hmMuted)
                }
            }
        }
        .toolbar {
            if changed {
                ToolbarItem(placement: .confirmationAction) {
                    Button(M.done, action: save).disabled(saving)
                }
            }
        }
        .onAppear { draft = signature?.onBehalfOf ?? "" }
        .alert(M.mailboxChangeFailed, isPresented: $failed) {}
    }

    private var changed: Bool {
        draft.trimmingCharacters(in: .whitespacesAndNewlines) != signature?.onBehalfOf ?? ""
    }

    private func save() {
        guard changed, !saving else { return }
        saving = true
        Task {
            defer { saving = false }
            do {
                try await store.setOnBehalfOf(draft)
                draft = signature?.onBehalfOf ?? ""
            } catch {
                failed = true
            }
        }
    }
}

private struct MailboxFact: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let title: String
    let value: String

    var body: some View {
        row
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(title)
            .accessibilityValue(value)
            .accessibilityAddTraits(.isStaticText)
    }

    @ViewBuilder
    private var row: some View {
        if typeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: SL.rowTextGap) {
                titleText
                valueText
            }
        } else {
            HStack(spacing: SL.rowGap) {
                titleText
                Spacer(minLength: 0)
                valueText.multilineTextAlignment(.trailing)
            }
        }
    }

    private var titleText: some View { Text(title).foregroundStyle(Color.hmText) }

    private var valueText: some View { Text(value).foregroundStyle(Color.hmMuted) }
}
