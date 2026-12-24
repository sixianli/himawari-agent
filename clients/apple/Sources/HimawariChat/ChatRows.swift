import Foundation
import HimawariCore

enum ChatRow: Identifiable, Equatable {
    case message(ThreadMessage)
    case process(runId: String, line: ProcessLine, failed: Bool, since: Date?, resendable: Bool)
    case streaming
    case queued(OutboxItem)
    case sent(OutgoingMessage)
    case awaiting
    case approvals(runId: String)
    case browser(runId: String, browser: BrowserProfile)
    case caption(VoiceCaptions.Spot)

    static let captionPrefix = "caption:"

    static let lone = BubblePlacement(timeAbove: nil, gapAbove: .newSpeaker)

    static func id(ofMessage messageId: String) -> String {
        "message:\(messageId)"
    }

    private static func id(ofProcess runId: String) -> String {
        "process:\(runId)"
    }

    var messageId: String? {
        if case let .message(message) = self { message.messageId } else { nil }
    }

    static func answeredOptions(in rows: [ChatRow]) -> Set<String> {
        var answered: Set<String> = []
        var ownerSpokeLater = false
        for row in rows.reversed() {
            switch row {
            case let .message(message) where message.role == .owner:
                ownerSpokeLater = true
            case .sent, .queued:
                ownerSpokeLater = true
            case let .caption(spot) where spot.role == .owner:
                ownerSpokeLater = true
            case let .message(message) where message.role == .agent:
                guard let options = message.options else { continue }
                if ownerSpokeLater || options.items.contains(where: { !$0.isOpen }) {
                    answered.insert(message.messageId)
                }
            default:
                continue
            }
        }
        return answered
    }

    var id: String {
        switch self {
        case let .message(message): Self.id(ofMessage: message.messageId)
        case let .process(runId, _, _, _, _): Self.id(ofProcess: runId)
        case .streaming: "streaming"
        case let .queued(item): Self.id(ofMessage: item.message.listedId)
        case let .sent(message): Self.id(ofMessage: message.listedId)
        case .awaiting: "awaiting"
        case let .approvals(runId): "approvals:\(runId)"
        case let .browser(runId, _): "browser:\(runId)"
        case let .caption(spot): Self.captionPrefix + spot.id
        }
    }

    var entry: BubbleEntry {
        switch self {
        case let .message(message):
            let speaker: BubbleSpeaker = switch message.role {
            case .agent: .her
            case .owner: .owner
            case .system: .other
            }
            return BubbleEntry(id: id, speaker: speaker, at: BubbleDates.date(message.committedAt))
        case .process, .awaiting, .browser:
            return .step(id: id)
        case let .approvals(runId):
            return .card(id: id, ofStep: Self.id(ofProcess: runId))
        case .streaming:
            return BubbleEntry(id: id, speaker: .her, at: nil)
        case let .queued(item):
            return BubbleEntry(id: id, speaker: .owner, at: item.message.createdAt)
        case let .sent(message):
            return BubbleEntry(id: id, speaker: .owner, at: message.createdAt)
        case let .caption(spot):
            return BubbleEntry(id: id, speaker: spot.role == .owner ? .owner : .her, at: nil)
        }
    }
}

struct ChatRowModel: Equatable {
    let row: ChatRow
    let text: String?
    let quote: BubbleQuote?
    var placement: BubblePlacement
    let herWidth: CGFloat
    let ownerWidth: CGFloat
    let flashing: Bool
    let online: Bool
    let hasSteps: Bool
    var optionsAnswered = false
    var selecting = false
    var substitution: ModelSubstitution? = nil
}

struct BubbleQuote: Equatable {
    let targetId: String?
    let fromAgent: Bool
    let line: String

    static func missing() -> BubbleQuote {
        BubbleQuote(targetId: nil, fromAgent: false, line: L.text("chat.reply.missing"))
    }

    var label: String? {
        guard targetId != nil else { return nil }
        return L.text(fromAgent ? "chat.reply.toAgent" : "chat.reply.toOwner")
    }
}

enum BubbleDates {
    private static let parsed = TextMemo<Date?>(limit: 4000)

    static func date(_ committedAt: String) -> Date? {
        parsed.value(for: committedAt) { text in
            (try? Date(text, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)))
                ?? (try? Date(text, strategy: Date.ISO8601FormatStyle()))
        }
    }
}

struct ChatRowPage: Equatable {
    let rows: [ChatRow]
    let hidesOlder: Bool
}

struct ChatRowLook: Equatable {
    var herWidth: CGFloat
    var ownerWidth: CGFloat
    var flashing: String?
    var selecting: String?
}

struct ApprovalCards: Equatable {
    var pending: Set<String> = []
    var shown = true
}

private struct ApprovalSpots {
    var below: [Int: String] = [:]
    var last: [String] = []
}

private struct BrowserSpot {
    let position: Int
    let underItsStep: Bool
    let row: ChatRow
}

extension ChatStore {
    func isEmptyChat(_ threadId: String) -> Bool {
        transcriptIndex(in: threadId).entries.isEmpty && queuedMessages(in: threadId).isEmpty && !showsStreaming(in: threadId)
    }

    func isReadable(_ messageId: String, in threadId: String) -> Bool {
        message(messageId, in: threadId).map { texts[$0.contentRef] != nil } ?? false
    }

    func rowPage(in threadId: String, approvals: ApprovalCards, captions: [VoiceCaptions.Spot] = [], closedBrowsers: Set<String> = [], limit: Int) -> ChatRowPage {
        let rows = newestRows(in: threadId, approvals: approvals, captions: captions, closedBrowsers: closedBrowsers) { $0.count > limit }
        return ChatRowPage(rows: rows.prefix(limit).reversed(), hidesOlder: rows.count > limit)
    }

    func rowsFromEnd(ofMessage messageId: String, in threadId: String, approvals: ApprovalCards, captions: [VoiceCaptions.Spot] = [], closedBrowsers: Set<String> = []) -> Int? {
        let wanted = ChatRow.id(ofMessage: messageId)
        let rows = newestRows(in: threadId, approvals: approvals, captions: captions, closedBrowsers: closedBrowsers) { $0.last?.id == wanted }
        return rows.lastIndex { $0.id == wanted }.map { $0 + 1 }
    }

    private func newestRows(in threadId: String, approvals: ApprovalCards, captions: [VoiceCaptions.Spot], closedBrowsers: Set<String>, until enough: ([ChatRow]) -> Bool) -> [ChatRow] {
        let captions = captions.filter { spot in spot.becomes.map { !isReadable($0, in: threadId) } ?? true }
        let stoodInFor = Set(captions.compactMap(\.becomes))
        let index = transcriptIndex(in: threadId)
        let spots = approvalSpots(for: approvals, in: threadId, index: index)
        let browser = browserSpot(closed: closedBrowsers, in: threadId, index: index)
        var shown = Set<String>()
        let sent = acceptedMessages(in: threadId).filter { index.message($0.listedId) == nil && shown.insert($0.listedId).inserted }
        let queued = queuedMessages(in: threadId).filter { index.message($0.message.listedId) == nil && shown.insert($0.message.listedId).inserted }

        var rows = captions.reversed().map(ChatRow.caption)
        rows += queued.reversed().map(ChatRow.queued)
        if showsStreaming(in: threadId) { rows.append(.streaming) }
        if awaitsReply(in: threadId) { rows.append(.awaiting) }
        rows += sent.reversed().map(ChatRow.sent)
        rows += spots.last.reversed().map { .approvals(runId: $0) }
        for position in index.entries.indices.reversed() {
            if enough(rows) { break }
            if let runId = spots.below[position] { rows.append(.approvals(runId: runId)) }
            if let browser, browser.position == position, browser.underItsStep { rows.append(browser.row) }
            switch index.entries[position] {
            case let .message(message): if !stoodInFor.contains(message.messageId) { rows.append(.message(message)) }
            case let .process(runId): if let row = processRow(runId, in: threadId) { rows.append(row) }
            }
            if let browser, browser.position == position, !browser.underItsStep { rows.append(browser.row) }
        }
        return rows
    }

    func rowModels(of rows: [ChatRow], in threadId: String, look: ChatRowLook) -> [ChatRowModel] {
        let placed = BubbleLayout.place(rows.map(\.entry))
        let answered = ChatRow.answeredOptions(in: rows)
        return rows.map { row in
            var text: String?
            var quote: BubbleQuote?
            var hasSteps = false
            var online = true
            var substitution: ModelSubstitution?
            switch row {
            case let .message(message):
                text = texts[message.contentRef]
                hasSteps = finishedSteps(of: message, in: threadId) != nil
                if message.role == .agent { substitution = message.runId.flatMap { modelSubstitution(for: $0, in: threadId) } }
                if message.role == .owner, message.chosenFrom == nil { quote = self.quote(inside: text, in: threadId) }
            case let .queued(item):
                quote = self.quote(inside: item.message.text, in: threadId)
                online = connection == .online
            case let .sent(message):
                quote = self.quote(inside: message.text, in: threadId)
            case .process, .streaming, .awaiting, .approvals, .browser, .caption:
                break
            }
            let messageId = row.messageId
            return ChatRowModel(
                row: row,
                text: text,
                quote: quote,
                placement: placed[row.id] ?? ChatRow.lone,
                herWidth: look.herWidth,
                ownerWidth: look.ownerWidth,
                flashing: messageId != nil && messageId == look.flashing,
                online: online,
                hasSteps: hasSteps,
                optionsAnswered: messageId.map(answered.contains) ?? false,
                selecting: messageId != nil && messageId == look.selecting,
                substitution: substitution
            )
        }
    }

    func finishedSteps(of message: ThreadMessage, in threadId: String) -> [ProcessStep]? {
        guard message.role == .agent, let runId = message.runId else { return nil }
        return processLine(for: runId, in: threadId)?.finishedSteps
    }

    func quote(of message: ThreadMessage) -> BubbleQuote {
        BubbleQuote(
            targetId: message.messageId,
            fromAgent: message.role == .agent,
            line: MessageReply.quoteLine(texts[message.contentRef] ?? "")
        )
    }

    private func quote(inside raw: String?, in threadId: String) -> BubbleQuote? {
        guard let raw, let target = MessageReply.split(raw).replyTo else { return nil }
        guard let original = message(target, in: threadId), original.role != .system, texts[original.contentRef] != nil else { return .missing() }
        return quote(of: original)
    }

    private func processRow(_ runId: String, in threadId: String) -> ChatRow? {
        guard let line = processLine(for: runId, in: threadId), line.showsInTranscript,
              !(line == .answering && streamingVisibleRuns[threadId] == runId)
        else { return nil }
        return .process(
            runId: runId,
            line: line,
            failed: run(runId, in: threadId)?.status == "failed",
            since: line.isInProgress ? ProcessLine.startedAt(records: executions[runId] ?? []) : nil,
            resendable: line.offersRetry && resendableText(forRun: runId, in: threadId) != nil
        )
    }

    private func isWaiting(_ runId: String, in threadId: String) -> Bool {
        if case .waiting = processLine(for: runId, in: threadId) { true } else { false }
    }

    private func browserSpot(closed: Set<String>, in threadId: String, index: TranscriptIndex) -> BrowserSpot? {
        guard let use = latestBrowserUse(in: threadId), !closed.contains(use.runId) else { return nil }
        let row = ChatRow.browser(runId: use.runId, browser: use.browser)
        if processRow(use.runId, in: threadId) != nil,
           let step = index.entries.lastIndex(where: { if case let .process(runId) = $0 { runId == use.runId } else { false } })
        {
            return BrowserSpot(position: step, underItsStep: true, row: row)
        }
        let answer = index.entries.firstIndex { if case let .message(message) = $0 { message.role == .agent && message.runId == use.runId } else { false } }
        return answer.map { BrowserSpot(position: $0, underItsStep: false, row: row) }
    }

    private func approvalSpots(for approvals: ApprovalCards, in threadId: String, index: TranscriptIndex) -> ApprovalSpots {
        var spots = ApprovalSpots()
        guard approvals.shown else { return spots }
        let waiting = index.openRuns.filter { isWaiting($0, in: threadId) }
        for runId in approvals.pending.union(waiting).sorted() where index.run(runId) != nil {
            guard let position = index.lastEntry(ofRun: runId) else {
                spots.last.append(runId)
                continue
            }
            if case .process = index.entries[position], processRow(runId, in: threadId) == nil {
                spots.last.append(runId)
            } else {
                spots.below[position] = runId
            }
        }
        return spots
    }
}
