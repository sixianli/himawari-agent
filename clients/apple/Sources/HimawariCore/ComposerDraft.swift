import Foundation
import Observation

@MainActor
@Observable
public final class ComposerDraft {
    public private(set) var hasWords: Bool
    @ObservationIgnored public private(set) var requestId = OutgoingMessage.newId()
    @ObservationIgnored var changed: (() -> Void)?

    public var text: String {
        didSet {
            let now = Self.hasWords(text)
            if now != hasWords { hasWords = now }
            guard text != oldValue else { return }
            if held != nil { held = nil }
            changed?()
        }
    }

    public private(set) var held: TypedSecret? {
        didSet { if held != oldValue { changed?() } }
    }

    public var attachments: [ChatAttachment] = [] {
        didSet {
            guard attachments.map(\.id) != oldValue.map(\.id) else { return }
            requestId = OutgoingMessage.newId()
            changed?()
        }
    }

    public var quoting: String? {
        didSet {
            guard quoting != oldValue else { return }
            picked = nil
            changed?()
        }
    }

    public private(set) var picked: PickedWords? {
        didSet { if picked != oldValue { changed?() } }
    }

    public func quote(_ messageId: String?, picked words: PickedWords? = nil) {
        quoting = messageId
        picked = messageId == nil ? nil : words
    }

    public var skill: NamedSkill? {
        didSet { if skill != oldValue { changed?() } }
    }

    public init(text: String = "", quoting: String? = nil, picked: PickedWords? = nil, skill: NamedSkill? = nil) {
        self.text = text
        self.quoting = quoting
        self.picked = quoting == nil ? nil : picked
        self.skill = skill
        hasWords = Self.hasWords(text)
    }

    public var hasContent: Bool { hasWords || !attachments.isEmpty || skill != nil }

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

    public func holdBack(_ words: String, cardWaiting: Bool = false) -> Bool {
        guard let found = TypedSecret.find(in: words, cardWaiting: cardWaiting) else { return false }
        if text != words { putBack(words) }
        held = TypedSecret.find(in: text, cardWaiting: cardWaiting) ?? TypedSecret(place: .inside, value: found.value)
        return true
    }

    public func takeOutHeld(standing: String) {
        guard let held else { return }
        text = held.rest(of: text, standing: standing)
    }

    var wordsToKeep: String { held?.rest(of: text, standing: "") ?? text }

    public func name(_ chosen: NamedSkill) {
        skill = chosen
        text = ""
    }

    public func add(_ words: String) {
        let named = NamedSkill.split(words)
        if let chosen = named.skill { skill = chosen }
        let words = named.text
        guard Self.hasWords(words) else { return }
        text = hasWords ? text + "\n" + words : words
    }

    private static func hasWords(_ text: String) -> Bool {
        text.contains { !$0.isWhitespace }
    }
}
