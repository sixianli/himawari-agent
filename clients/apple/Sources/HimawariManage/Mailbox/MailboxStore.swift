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

    public struct Listing: Equatable {
        public fileprivate(set) var phase: Phase = .loading
        public fileprivate(set) var mails: [MailboxMail] = []
        public fileprivate(set) var more: String?
        public fileprivate(set) var loadingMore = false
    }

    public private(set) var phase: Phase = .loading
    public private(set) var mailbox: Mailbox?
    public private(set) var listings: [MailboxDirection: Listing] = [:]
    public private(set) var letters: [String: LetterPhase] = [:]
    public private(set) var changing = false
    public var failedChange = false

    public nonisolated static let nameLimit = 60

    @ObservationIgnored private let backend: MailboxBackend

    public init(gateway: ManageGateway) {
        backend = MailboxBackend(
            mailbox: { try await gateway.read(.v2, "mailbox.read", decode: Mailbox.decode) },
            mails: { direction, before in
                try await gateway.read(.v2, "mailbox.mails.read", payload: ["direction": .string(direction.rawValue), "before": before.map { .string($0) } ?? .null], decode: MailboxMails.decode)
            },
            letter: { mailId in
                try await gateway.read(.v2, "mailbox.mail.read", payload: ["mailId": .string(mailId)], decode: MailboxLetter.decode)
            },
            change: { pause in
                _ = try await gateway.command(
                    .v2,
                    "mailbox.change",
                    payload: ["action": .string(pause ? "pause" : "resume")],
                    options: ManageCommandOptions(confirmReason: M.mailboxReason(pause: pause))
                )
            },
            sign: { name in
                _ = try await gateway.command(
                    .v2,
                    "mailbox.signature.change",
                    payload: ["onBehalfOf": name.map { .string($0) } ?? .null],
                    options: ManageCommandOptions(confirmReason: M.mailboxSignature)
                )
            },
            changeAccount: { address, close in
                _ = try await gateway.command(
                    .v2,
                    "mailbox.address.change",
                    payload: ["address": .string(address), "action": .string(close ? "close" : "open")],
                    options: ManageCommandOptions(confirmReason: close ? M.mailboxAccountClose : M.mailboxAccountOpen)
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

    public func listing(_ direction: MailboxDirection) -> Listing { listings[direction] ?? Listing() }

    public func loadMails(_ direction: MailboxDirection) async {
        do {
            let page = try await backend.mails(direction, nil)
            listings[direction, default: Listing()].mails = page.mails
            listings[direction, default: Listing()].more = page.more
            listings[direction, default: Listing()].phase = .loaded
        } catch {
            if listing(direction).phase != .loaded { listings[direction, default: Listing()].phase = .failed }
        }
    }

    public func loadMoreMails(_ direction: MailboxDirection) async {
        guard let before = listing(direction).more, !listing(direction).loadingMore else { return }
        listings[direction]?.loadingMore = true
        defer { listings[direction]?.loadingMore = false }
        guard let page = try? await backend.mails(direction, before), listing(direction).more == before else { return }
        let shown = Set(listing(direction).mails.map(\.mailId))
        listings[direction]?.mails += page.mails.filter { !shown.contains($0.mailId) }
        listings[direction]?.more = page.more
    }

    public func setOnBehalfOf(_ text: String) async throws {
        let name = String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(Self.nameLimit))
        try await backend.sign(name.isEmpty ? nil : name)
        await load()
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
        await finish(from: before) { try await backend.change(paused) }
    }

    public func account(_ address: String) -> Mailbox.Account? {
        mailbox?.accounts?.first { $0.address == address }
    }

    public func setAccountClosed(_ address: String, _ closed: Bool) async {
        guard !changing, let before = mailbox, let index = before.accounts?.firstIndex(where: { $0.address == address }), before.accounts?[index].closed != closed else { return }
        changing = true
        defer { changing = false }
        mailbox?.accounts?[index].closed = closed
        await finish(from: before) { try await backend.changeAccount(address, closed) }
    }

    private func finish(from before: Mailbox, _ change: @MainActor () async throws -> Void) async {
        do {
            try await change()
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
    var mails: @MainActor (MailboxDirection, String?) async throws -> MailboxMails
    var letter: @MainActor (String) async throws -> MailboxLetter
    var change: @MainActor (Bool) async throws -> Void
    var sign: @MainActor (String?) async throws -> Void
    var changeAccount: @MainActor (String, Bool) async throws -> Void
}
