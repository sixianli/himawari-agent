#if os(macOS)
import HimawariCore
import HimawariDesign
import SwiftUI

struct MacMailboxPage: View {
    enum Row: Hashable {
        case address
        case account(String)
        case mail(String)
    }

    let store: MailboxStore
    var now: () -> Date = Date.init
    @State private var selection: Row?
    @State private var editingSignature = false
    @State private var copied = false

    private var directions: [MailboxDirection] {
        store.mailbox?.signature == nil ? [.received] : [.received, .sent]
    }

    private var accounts: [Mailbox.Account] { store.mailbox?.accounts ?? [] }

    private var rows: [Row] {
        guard store.mailbox != nil else { return [] }
        return [.address] + accounts.map { .account($0.address) } + directions.flatMap { store.listing($0).mails }.map { .mail($0.mailId) }
    }

    var body: some View {
        ListAndDetail(rows, selection: $selection) {
            if let mailbox = store.mailbox {
                ListedRow(Row.address) {
                    ListedTitle(mailbox.address, detail: mailbox.paused ? M.mailboxPaused : nil)
                }
            }
            if !accounts.isEmpty {
                Section {
                    ForEach(accounts) { account in
                        ListedRow(Row.account(account.address)) {
                            ListedTitle(account.site, detail: account.closed ? M.mailboxAccountClosed : account.address)
                        }
                    }
                } header: {
                    ListedHeader(M.mailboxAccounts)
                }
            }
            ForEach(directions, id: \.self) { mails($0) }
        } detail: { row in
            switch row {
            case .address:
                if let mailbox = store.mailbox { address(mailbox) }
            case .account(let address):
                if let account = store.account(address) { self.account(account) }
            case .mail(let id):
                letter(id)
                    .task { await store.loadLetter(id) }
            }
        } nothing: {
            nothing
        }
        .task { await load() }
        .onChange(of: selection) { editingSignature = false }
        .alert(M.mailboxChangeFailed, isPresented: Binding(get: { store.failedChange }, set: { store.failedChange = $0 })) {}
    }

    private func load() async {
        await store.load()
        for direction in directions { await store.loadMails(direction) }
    }

    @ViewBuilder
    private var nothing: some View {
        if store.phase == .loading {
            LoadingState()
        } else {
            LoadFailedState(title: M.mailboxLoadFailed) { await load() }
        }
    }

    private func mails(_ direction: MailboxDirection) -> some View {
        let listing = store.listing(direction)
        return Section {
            ForEach(listing.mails) { mail in
                ListedRow(Row.mail(mail.mailId)) {
                    ListedTitle(
                        mail.subject ?? M.mailboxNoSubject,
                        detail: (direction == .sent ? mail.to : M.mailboxSender(mail.sender)) + " · " + M.dayAndTime(mail.receivedAt, now: now())
                    )
                }
            }
            if listing.mails.isEmpty {
                empty(direction, phase: listing.phase)
            }
            if listing.more != nil {
                Button(M.doneActionsLoadMore) { Task { await store.loadMoreMails(direction) } }
                    .disabled(listing.loadingMore)
            }
        } header: {
            ListedHeader(M.mailboxList(direction))
        }
    }

    @ViewBuilder
    private func empty(_ direction: MailboxDirection, phase: MailboxStore.Phase) -> some View {
        switch phase {
        case .loading:
            EmptyView()
        case .loaded:
            Text(direction == .received ? M.mailboxReceivedEmpty : M.mailboxSentEmpty)
                .hmType(DesignTokens.TypeScale.secondary)
                .foregroundStyle(Color.hmMuted)
                .padding(.horizontal, DesignTokens.Size.rowGap)
        case .failed, .unsupported:
            Button(M.mailboxLoadFailed) { Task { await store.loadMails(direction) } }
        }
    }

    @ViewBuilder
    private func address(_ mailbox: Mailbox) -> some View {
        if editingSignature {
            PaneStack(close: { editingSignature = false }) { MailboxSignaturePage(store: store) }
        } else {
            DetailPane(mailbox.address, note: mailbox.paused ? (mailbox.signature == nil ? M.mailboxPausedNote : M.mailboxPausedBothNote) : M.mailboxReceivedEmptyDetail) {
                DetailRows {
                    DetailRow(M.mailboxOwners, mailbox.ownerMailboxes.isEmpty ? M.mailboxOwnersEmptyDetail : mailbox.ownerMailboxes.map(\.address).joined(separator: "\n"))
                    if let signature = mailbox.signature {
                        DetailRow(M.mailboxSignature, signature.line)
                    }
                    if let expires = mailbox.domainExpiresAt {
                        DetailRow(M.mailboxDomainExpiry(mailbox.domain), SystemDate.day(expires))
                    }
                }
                DetailButtons {
                    Button(copied ? M.mailboxCopied : M.mailboxCopy) {
                        SystemCopy.write(mailbox.address)
                        copied = true
                    }
                    if mailbox.signature != nil {
                        Button(M.mailboxSignature) { editingSignature = true }
                    }
                    Button(role: mailbox.paused ? nil : .destructive) {
                        Task { await store.setPaused(!mailbox.paused) }
                    } label: {
                        Text(mailbox.paused ? M.mailboxTurnOn : M.mailboxTurnOff)
                            .foregroundStyle(mailbox.paused ? Color.hmText : Color.hmDanger)
                    }
                    .disabled(store.changing)
                }
                note(M.mailboxOwnersNote)
            }
        }
    }

    private func account(_ account: Mailbox.Account) -> some View {
        DetailPane(account.site, note: account.closed ? M.mailboxAccountClosedNote : M.mailboxAccountOpenNote) {
            DetailRows {
                DetailRow(M.mailboxAccountAddress, account.address)
                if account.passwordKept {
                    DetailRow(M.mailboxAccountPassword, M.mailboxAccountPasswordKept)
                }
            }
            DetailButtons {
                Button(role: account.closed ? nil : .destructive) {
                    Task { await store.setAccountClosed(account.address, !account.closed) }
                } label: {
                    Text(account.closed ? M.mailboxAccountOpen : M.mailboxAccountClose)
                        .foregroundStyle(account.closed ? Color.hmText : Color.hmDanger)
                }
                .disabled(store.changing)
                .accessibilityIdentifier("mailbox-account-power")
            }
        }
    }

    @ViewBuilder
    private func letter(_ id: String) -> some View {
        switch store.letter(id) {
        case .loading:
            LoadingState()
        case .failed:
            LoadFailedState(title: M.mailboxLetterFailed) { await store.loadLetter(id) }
        case .loaded(let letter):
            DetailPane(letter.mail.subject ?? M.mailboxNoSubject, note: M.dayAndTime(letter.mail.receivedAt, now: now())) {
                facts(letter)
                if let text = letter.text {
                    ForEach(Array(MailboxLetter.pieces(text).enumerated()), id: \.offset) { _, piece in
                        Text(piece)
                            .hmType(DesignTokens.TypeScale.bubble)
                            .foregroundStyle(Color.hmText)
                            .textSelection(.enabled)
                    }
                } else {
                    note(M.mailboxNoText)
                }
                if !letter.complete { note(M.mailboxIncomplete) }
                if let explained = MailboxLetterPage.note(letter.mail.sender) { note(explained) }
            }
        }
    }

    private func facts(_ letter: MailboxLetter) -> some View {
        DetailRows {
            if letter.mail.sender == .himawari {
                DetailRow(M.mailboxSentTo, letter.mail.to)
                DetailRow(M.mailboxSentFrom, M.mailboxTitle)
            } else {
                if letter.mail.sender != .delivery {
                    if let from = letter.mail.from { DetailRow(M.mailboxFrom, from) }
                    DetailRow(M.mailboxKnownAs, M.mailboxSender(letter.mail.sender))
                }
                DetailRow(M.mailboxTo, letter.mail.to)
            }
            if !letter.files.isEmpty {
                DetailRow(M.mailboxFiles, letter.files.map { "\($0.name) · \(M.mailboxFileSize($0.bytes))" }.joined(separator: "\n"))
            }
        }
    }

    private func note(_ text: String) -> some View {
        Text(text)
            .hmType(DesignTokens.TypeScale.secondary)
            .foregroundStyle(Color.hmMuted)
    }
}
#endif
