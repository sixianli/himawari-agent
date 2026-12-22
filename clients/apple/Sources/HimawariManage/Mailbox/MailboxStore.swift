import Foundation
import HimawariCore
import Observation

@MainActor
@Observable
public final class MailboxStore {
    public enum Phase: Equatable {
        case loading
        case loaded
        case unsupported
        case failed
    }

    public enum LetterPhase: Equatable {
        case loading
        case loaded(MailboxLetter)
        case failed
    }

    public private(set) var phase: Phase = .loading
    public private(set) var mailbox: Mailbox?
    public private(set) var mailsPhase: Phase = .loading
    public private(set) var mails: [MailboxMail] = []
    public private(set) var more: String?
    public private(set) var letters: [String: LetterPhase] = [:]
    public private(set) var changing = false
    public private(set) var loadingMore = false
    public var failedChange = false

    @ObservationIgnored private let backend: MailboxBackend

    public init(gateway: ManageGateway) {
        backend = MailboxBackend(
            mailbox: { try Mailbox.decode(try await gateway.read(.v2, "mailbox.read")) },
            mails: { before in
                try MailboxMails.decode(try await gateway.read(.v2, "mailbox.mails.read", payload: ["before": before.map { .string($0) } ?? .null]))
            },
            letter: { mailId in
                try MailboxLetter.decode(try await gateway.read(.v2, "mailbox.mail.read", payload: ["mailId": .string(mailId)]))
            },
            change: { pause in
                _ = try await gateway.command(
                    .v2,
                    "mailbox.change",
                    payload: ["action": .string(pause ? "pause" : "resume")],
                    options: ManageCommandOptions(confirmReason: M.mailboxReason(pause: pause))
                )
            }
        )
    }

    init(backend: MailboxBackend, mailbox: Mailbox? = nil) {
        self.backend = backend
        self.mailbox = mailbox
        if mailbox != nil { phase = .loaded }
    }

    public func load() async {
        do {
            mailbox = try await backend.mailbox()
            phase = .loaded
        } catch let error as ManageGatewayError where TimersStore.isUnsupported(error) {
            phase = .unsupported
        } catch {
            if phase != .loaded { phase = .failed }
        }
    }

    public func loadMails() async {
        do {
            let page = try await backend.mails(nil)
            mails = page.mails
            more = page.more
            mailsPhase = .loaded
        } catch {
            if mailsPhase != .loaded { mailsPhase = .failed }
        }
    }

    public func loadMoreMails() async {
        guard let before = more, !loadingMore else { return }
        loadingMore = true
        defer { loadingMore = false }
        guard let page = try? await backend.mails(before), more == before else { return }
        let shown = Set(mails.map(\.mailId))
        mails += page.mails.filter { !shown.contains($0.mailId) }
        more = page.more
    }

    public func letter(_ mailId: String) -> LetterPhase { letters[mailId] ?? .loading }

    public func loadLetter(_ mailId: String) async {
        if case .loaded = letters[mailId] { return }
        letters[mailId] = .loading
        do {
            letters[mailId] = .loaded(try await backend.letter(mailId))
        } catch {
            letters[mailId] = .failed
        }
    }

    public func setPaused(_ paused: Bool) async {
        guard !changing, let before = mailbox, before.paused != paused else { return }
        changing = true
        defer { changing = false }
        mailbox?.paused = paused
        do {
            try await backend.change(paused)
        } catch {
            mailbox = before
            failedChange = true
            return
        }
        await load()
    }
}

struct MailboxBackend {
    var mailbox: @MainActor () async throws -> Mailbox
    var mails: @MainActor (String?) async throws -> MailboxMails
    var letter: @MainActor (String) async throws -> MailboxLetter
    var change: @MainActor (Bool) async throws -> Void
}
