import Foundation
import Observation

@MainActor
@Observable
public final class ComposerDraft {
    public private(set) var hasWords: Bool
    @ObservationIgnored public private(set) var requestId = OutgoingMessage.newId()

    public var text: String {
        didSet {
            let now = Self.hasWords(text)
            if now != hasWords { hasWords = now }
        }
    }

    public var attachments: [ChatAttachment] = [] {
        didSet {
            if attachments.map(\.id) != oldValue.map(\.id) { requestId = OutgoingMessage.newId() }
        }
    }

    public init(text: String = "") {
        self.text = text
        hasWords = Self.hasWords(text)
    }

    public var hasContent: Bool { hasWords || !attachments.isEmpty }

    public func attach(_ picked: [ChatAttachment], limit: Int) -> Bool {
        let known = Set(attachments.map(\.id))
        let fresh = picked.filter { !known.contains($0.id) }
        let room = max(0, limit - attachments.count)
        if room > 0, !fresh.isEmpty { attachments += fresh.prefix(room) }
        return fresh.count <= room
    }

    public func detach(_ id: String) {
        attachments.removeAll { $0.id == id }
    }

    public func detach(_ sent: [ChatAttachment]) {
        let ids = Set(sent.map(\.id))
        attachments.removeAll { ids.contains($0.id) }
    }

    public func putBack(_ returned: [ChatAttachment]) {
        let ids = Set(returned.map(\.id))
        attachments = returned + attachments.filter { !ids.contains($0.id) }
    }

    public func putBack(_ words: String) {
        guard Self.hasWords(words) else { return }
        text = hasWords ? words + " " + text : words
    }

    private static func hasWords(_ text: String) -> Bool {
        text.contains { !$0.isWhitespace }
    }
}
