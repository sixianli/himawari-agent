import Foundation

public struct VoiceCaptions: Sendable, Equatable {
    public struct Line: Sendable, Equatable, Identifiable {
        public let id: String
        public let role: MessageRole
        public let text: String
        public let becomes: String?
        public let cut: Bool

        public var spot: Spot { Spot(id: id, role: role, becomes: becomes, cut: cut) }
    }

    public struct Spot: Sendable, Equatable, Identifiable {
        public let id: String
        public let role: MessageRole
        public let becomes: String?
        public let cut: Bool

        public init(id: String, role: MessageRole, becomes: String? = nil, cut: Bool = false) {
            self.id = id
            self.role = role
            self.becomes = becomes
            self.cut = cut
        }
    }

    private struct Said: Sendable, Equatable {
        let piece: VoiceHeard
        let part: Int
        var becomes: String?
    }

    private struct Reply: Sendable, Equatable {
        let number: Int
        let part: Int
        var text = ""
        var becomes: String?
        var cut = false
    }

    private var said: [Said] = []
    private var saying: Said?
    private var replies: [Reply] = []
    private var replyStarts: [Int] = []
    public private(set) var ignored: VoiceIgnored?

    public init() {}

    public var isEmpty: Bool { said.isEmpty && saying == nil && replies.isEmpty && ignored == nil }

    public var lines: [Line] {
        let words = said + (saying.map { [$0] } ?? [])
        let ignoredPart = ignored.map { ignored in replyStarts.count { $0 <= ignored.middleMs } }
        let parts = Set(words.map(\.part)).union(replies.map(\.part)).union(ignoredPart.map { [$0] } ?? []).sorted()
        return parts.flatMap { part in
            ownerLines(words.filter { $0.part == part }) + replies.filter { $0.part == part && !$0.text.isEmpty }.map { reply in
                Line(id: "voice-reply-\(reply.number)", role: .agent, text: reply.text, becomes: reply.becomes, cut: reply.cut)
            } + (part == ignoredPart ? ignoredLines : [])
        }
    }

    private var ignoredLines: [Line] {
        ignored.map { [Line(id: "voice-ignored-\($0.fromMs)", role: .system, text: $0.text, becomes: nil, cut: false)] } ?? []
    }

    private func ownerLines(_ words: [Said]) -> [Line] {
        var lines: [Line] = []
        for word in words {
            if let last = lines.last, last.becomes == word.becomes {
                lines[lines.count - 1] = Line(id: last.id, role: .owner, text: last.text + word.piece.text, becomes: last.becomes, cut: false)
            } else {
                lines.append(Line(id: "voice-owner-\(word.piece.fromMs)", role: .owner, text: word.piece.text, becomes: word.becomes, cut: false))
            }
        }
        return lines.compactMap { line in
            let text = line.text.trimmingCharacters(in: .whitespacesAndNewlines)
            return text.isEmpty ? nil : Line(id: line.id, role: line.role, text: text, becomes: line.becomes, cut: line.cut)
        }
    }

    public mutating func heard(_ piece: VoiceHeard) {
        let part = replyStarts.count { $0 <= piece.middleMs }
        let word = Said(piece: piece, part: part)
        if piece.isFinal {
            if let waiting = saying, piece.toMs > waiting.piece.fromMs { saying = nil }
            said.append(word)
        } else {
            saying = word
        }
    }

    public mutating func ignored(_ words: VoiceIgnored) { ignored = words }

    public mutating func claimIgnored() -> String? {
        defer { ignored = nil }
        return ignored?.text
    }

    public mutating func dropAllButIgnored() {
        let kept = ignored
        self = VoiceCaptions()
        ignored = kept
    }

    public mutating func speaking(reply: Int, atMs: Int) {
        replyStarts.append(atMs)
        replies.append(Reply(number: reply, part: replyStarts.count - 1))
    }

    public mutating func saying(reply: Int, text: String) {
        change(reply) { $0.text += text }
    }

    public mutating func stopped(reply: Int) {
        change(reply) { $0.cut = true }
    }

    public mutating func kept(_ kept: VoiceKept) {
        if let owner = kept.ownerMessageId {
            if let last = ignored, last.toMs <= kept.throughMs { ignored = nil }
            for index in said.indices where said[index].becomes == nil && said[index].piece.middleMs <= kept.throughMs {
                said[index].becomes = owner
            }
        } else if kept.replyMessageId == nil {
            said.removeAll { $0.becomes == nil && $0.piece.middleMs <= kept.throughMs }
        }
        if let number = kept.reply {
            if let message = kept.replyMessageId {
                change(number) { $0.becomes = message }
            } else {
                replies.removeAll { $0.number == number }
            }
        }
    }

    public mutating func drop(where arrived: (String) -> Bool) {
        said.removeAll { $0.becomes.map(arrived) ?? false }
        replies.removeAll { $0.becomes.map(arrived) ?? false }
    }

    private mutating func change(_ number: Int, _ edit: (inout Reply) -> Void) {
        guard let index = replies.firstIndex(where: { $0.number == number }) else { return }
        edit(&replies[index])
    }
}
