#if canImport(SQLite3)
import Foundation

public struct MessageFinder: Sendable {
    public struct Limits: Sendable {
        public var reading: Duration = .seconds(8)
        public var shownAtOnce = 8
        public var linesAtOnce = 60
        public var reach = 3
        public var characters = 600

        public init() {}
    }

    private let file: URL
    private let people: @Sendable () -> MessagePeople
    private let limits: Limits

    public init(file: URL, people: @escaping @Sendable () -> MessagePeople, limits: Limits = Limits()) {
        self.file = file
        self.people = people
        self.limits = limits
    }

    public func find(_ question: MessageQuestion, within maximum: Int?) throws -> JSONObject {
        do {
            return try MessageLook(store: MessageStore(file: file), people: people(), question: question, limits: limits).answer(within: maximum)
        } catch let failure as DeviceActionFailure {
            throw failure
        } catch {
            throw MessageFindingProblem.unreadable.failure
        }
    }
}

private struct MessageLook {
    let store: MessageStore
    let people: MessagePeople
    let question: MessageQuestion
    let limits: MessageFinder.Limits
    let chats: [Int64: MessageChat]
    let senders: [Int64: String]

    init(store: MessageStore, people: MessagePeople, question: MessageQuestion, limits: MessageFinder.Limits) throws {
        self.store = store
        self.people = people
        self.question = question
        self.limits = limits
        chats = try store.chats()
        senders = try store.senders()
    }

    func answer(within maximum: Int?) throws -> JSONObject {
        if let wish = question.chatId, !chats.values.contains(where: { $0.id == wish }) { throw DeviceActionFailure(.targetMissing) }
        let unmatched = question.people.filter { !isKnown($0) }
        let pointers = try store.pointers(from: question.from, to: question.to).filter(isAsked)
        var answer: JSONObject = [:]
        if !people.areKnown { answer["namesUnavailable"] = .bool(true) }
        if !unmatched.isEmpty { answer["peopleNotFound"] = .strings(unmatched) }
        let passages: [Passage]
        if question.words.isEmpty {
            answer["found"] = .number(Double(pointers.count))
            passages = try latest(pointers)
        } else {
            let search = try matching(pointers)
            answer["found"] = .number(Double(search.hits.count))
            if let reached = search.reached { answer["searchedBackTo"] = .string(DeviceActionTime.localText(store.date(reached))) }
            passages = try surrounding(search.hits)
        }
        let room = maximum.map { $0 - (DeviceActionListing.size(of: answer) ?? 0) }
        return DeviceActionListing.fit(passages.map(described), as: "passages", within: room).merging(answer) { own, _ in own }
    }

    private struct Passage {
        let chat: Int64
        var lines: [StoredMessage]
        var hits: Set<Int64>
    }

    private func isKnown(_ wish: String) -> Bool {
        let keys = people.keys(for: wish)
        return senders.values.contains { keys.contains(MessagePeople.key($0)) } || chats.values.contains { isTitled($0, wish) }
    }

    private func isTitled(_ chat: MessageChat, _ wish: String) -> Bool {
        PhotoSearch.folded(chat.title).contains(PhotoSearch.folded(wish))
    }

    private var isAsked: (MessagePointer) -> Bool {
        if let wish = question.chatId { return { chats[$0.chat]?.id == wish } }
        guard !question.people.isEmpty else { return { _ in true } }
        let keys = Set(question.people.flatMap { people.keys(for: $0) })
        let fromThem = Set(senders.filter { keys.contains(MessagePeople.key($0.value)) }.keys)
        let withThem = Set(chats.values.filter { chat in
            question.people.contains { isTitled(chat, $0) } || (!chat.isGroup && chat.addresses.contains { keys.contains(MessagePeople.key($0)) })
        }.map(\.row))
        return { withThem.contains($0.chat) || (!$0.fromMe && fromThem.contains($0.sender)) }
    }

    private func latest(_ pointers: [MessagePointer]) throws -> [Passage] {
        let lines = try store.messages(Array(pointers.dropFirst(question.skip).prefix(limits.linesAtOnce)))
        var passages: [Passage] = []
        for line in lines {
            if let index = passages.firstIndex(where: { $0.chat == line.pointer.chat }) {
                passages[index].lines.insert(line, at: 0)
            } else {
                passages.append(Passage(chat: line.pointer.chat, lines: [line], hits: []))
            }
        }
        return passages
    }

    private func matching(_ pointers: [MessagePointer]) throws -> (hits: [MessagePointer], reached: MessagePointer?) {
        let sought = question.words.map(PhotoSearch.folded)
        let deadline = ContinuousClock.now + limits.reading
        var scored: [(pointer: MessagePointer, score: Int)] = []
        var reached: MessagePointer?
        for start in stride(from: 0, to: pointers.count, by: MessageStore.readAtOnce) {
            if start > 0, ContinuousClock.now >= deadline {
                reached = pointers[start - 1]
                break
            }
            for message in try store.messages(Array(pointers[start ..< min(start + MessageStore.readAtOnce, pointers.count)])) {
                guard let text = message.text.map(PhotoSearch.folded) else { continue }
                let score = sought.count { text.contains($0) }
                if score > 0 { scored.append((message.pointer, score)) }
            }
        }
        let ordered = scored.enumerated().sorted { one, other in
            one.element.score == other.element.score ? one.offset < other.offset : one.element.score > other.element.score
        }
        return (ordered.map(\.element.pointer), reached)
    }

    private func surrounding(_ hits: [MessagePointer]) throws -> [Passage] {
        var passages: [Passage] = []
        for hit in hits.dropFirst(question.skip).prefix(limits.shownAtOnce) {
            let lines = try store.messages(try store.around(hit, reach: limits.reach))
            let rows = Set(lines.map(\.pointer.row))
            guard let index = passages.firstIndex(where: { $0.chat == hit.chat && !rows.isDisjoint(with: $0.lines.map(\.pointer.row)) }) else {
                passages.append(Passage(chat: hit.chat, lines: lines, hits: [hit.row]))
                continue
            }
            let known = Set(passages[index].lines.map(\.pointer.row))
            passages[index].lines = (passages[index].lines + lines.filter { !known.contains($0.pointer.row) })
                .sorted { ($0.pointer.date, $0.pointer.row) < ($1.pointer.date, $1.pointer.row) }
            passages[index].hits.insert(hit.row)
        }
        return passages
    }

    private func described(_ passage: Passage) -> JSONObject {
        let chat = chats[passage.chat]
        let others = (chat?.addresses ?? []).map(shown)
        var item: JSONObject = [
            "chatId": .string(chat?.id ?? ""),
            "group": .bool(chat?.isGroup ?? false),
            "with": .strings(others),
            "lines": .array(passage.lines.map { .object(described($0, isHit: passage.hits.contains($0.pointer.row))) }),
        ]
        if let title = chat?.title, !title.isEmpty { item["name"] = .string(title) }
        return item
    }

    private func described(_ message: StoredMessage, isHit: Bool) -> JSONObject {
        var line: JSONObject = ["at": .string(DeviceActionTime.localText(store.date(message.pointer)))]
        if message.pointer.fromMe {
            line["fromMe"] = .bool(true)
        } else {
            line["from"] = .string(senders[message.pointer.sender].map(shown) ?? "")
        }
        if let text = message.text {
            line["text"] = .string(String(text.prefix(limits.characters)))
            if text.count > limits.characters { line["cut"] = .bool(true) }
        }
        if message.hasAttachment { line["attachment"] = .bool(true) }
        if isHit { line["hit"] = .bool(true) }
        return line
    }

    private func shown(_ address: String) -> String {
        people.name(of: address) ?? address
    }
}
#endif
