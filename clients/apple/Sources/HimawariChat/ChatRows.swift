import Foundation
import HimawariCore

struct JobRow: Equatable {
    let messageId: String
    let runId: String
    let line: ProcessLine
    var step: ProcessStep?
    var stoppedAt: String?
    var hasSteps = false
    var refusal: RunFailure.Refusal?
    var answeredBelow: TranscriptLayout.AnsweredBelow?
}

enum ChatRow: Identifiable, Equatable {
    case message(ThreadMessage)
    case receipt(ReceiptRow)
    case job(JobRow)
    case streaming(runId: String)
    case queued(OutboxItem)
    case sent(OutgoingMessage)
    case awaiting(messageId: String)
    case approvals(runId: String, under: String)
    case deleted(Int)
    case browser(runId: String)
    case caption(VoiceCaptions.Spot)

    static let captionPrefix = "caption:"

    static let lone = BubblePlacement(timeAbove: nil, gapAbove: .newMatter)

    static func id(ofMessage messageId: String) -> String {
        "message:\(messageId)"
    }

    static func id(ofJob messageId: String) -> String {
        "job:\(messageId)"
    }

    static func id(ofStreaming runId: String) -> String {
        "streaming:\(runId)"
    }

    static func isStreaming(_ id: String) -> Bool {
        id.hasPrefix(Self.id(ofStreaming: ""))
    }

    var messageId: String? {
        if case let .message(message) = self { message.messageId } else { nil }
    }

    static func selecting(_ picked: String?, in rows: [ChatRow]) -> String? {
        guard let picked else { return nil }
        let streaming = id(ofStreaming: picked)
        return rows.last { row in
            if case let .message(message) = row { return message.messageId == picked || (message.role == .agent && message.runId == picked) }
            return row.id == streaming
        }?.id
    }

    static func latestProjects(in rows: [ChatRow]) -> [String: [String]] {
        var shown: Set<String> = []
        var latest: [String: [String]] = [:]
        for row in rows.reversed() {
            guard case let .message(message) = row, message.role == .agent else { continue }
            let projects = message.projects.filter { shown.insert($0).inserted }
            if !projects.isEmpty { latest[message.messageId] = projects }
        }
        return latest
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
        case let .receipt(receipt): "receipt:\(receipt.messageId)"
        case let .job(job): Self.id(ofJob: job.messageId)
        case let .streaming(runId): Self.id(ofStreaming: runId)
        case let .queued(item): Self.id(ofMessage: item.message.listedId)
        case let .sent(message): Self.id(ofMessage: message.listedId)
        case let .awaiting(messageId): Self.id(ofJob: messageId)
        case let .approvals(runId, _): "approvals:\(runId)"
        case .deleted: "deleted"
        case let .browser(runId): "browser:\(runId)"
        case let .caption(spot): Self.captionPrefix + spot.id
        }
    }

    private static func speaker(of spot: VoiceCaptions.Spot) -> BubbleSpeaker {
        switch spot.role {
        case .owner: .owner
        case .agent: .her
        case .system: .other
        }
    }

    static func entries(of rows: [ChatRow], in index: TranscriptIndex, question: (_ runId: String) -> String?) -> [BubbleEntry] {
        rows.enumerated().map { position, row in
            row.entry(in: index, before: rows.dropFirst(position + 1).first, question: question)
        }
    }

    func entry(in index: TranscriptIndex, before next: ChatRow? = nil, question: (_ runId: String) -> String? = { _ in nil }) -> BubbleEntry {
        switch self {
        case let .message(message):
            let speaker: BubbleSpeaker = switch message.role {
            case .agent: .her
            case .owner: .owner
            case .system: .other
            }
            return BubbleEntry(
                id: id,
                speaker: speaker,
                at: BubbleDates.date(message.committedAt),
                matter: index.matter(ofMessage: message.messageId) ?? .whateverIsAbove,
                staysWithItsQuestion: index.staysWithItsQuestion(message.messageId)
            )
        case let .receipt(receipt):
            return .line(id: id, matter: index.matter(ofMessage: receipt.messageId) ?? .whateverIsAbove)
        case let .job(job):
            return .line(id: id, matter: index.matter(ofMessage: job.messageId) ?? .whateverIsAbove)
        case let .awaiting(messageId):
            return .line(id: id, matter: .about(messageId))
        case .approvals, .deleted:
            return .line(id: id)
        case let .browser(runId):
            if case let .message(message) = next, message.runId == runId {
                return .line(id: id, matter: index.matter(ofMessage: message.messageId) ?? .whateverIsAbove)
            }
            return .line(id: id)
        case let .streaming(runId):
            let matter = index.placesWriting(ofRun: runId) ? index.matter(ofRun: runId) : question(runId).map { .about($0) }
            return BubbleEntry(id: id, speaker: .her, at: nil, matter: matter ?? .whateverIsAbove)
        case let .queued(item):
            return BubbleEntry(id: id, speaker: .owner, at: item.message.createdAt, matter: .about(item.message.listedId))
        case let .sent(message):
            return BubbleEntry(id: id, speaker: .owner, at: message.createdAt, matter: .about(message.listedId))
        case let .caption(spot):
            return BubbleEntry(id: id, speaker: Self.speaker(of: spot), at: nil, matter: spot.role == .owner ? .about(spot.id) : .whateverIsAbove)
        }
    }
}

struct ChatRowModel: Equatable, Sendable {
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
    var projects: [String] = []
    var selecting = false
    var steps: [StepMark] = []
    var pointed: PickedWords?
    var mark: RoundMark?
    var puttingBack = false
    var substitution: ModelSubstitution? = nil
    var choices: WordsChoices? = nil
    var drawings: [String: MessageFile] = [:]
}

struct StepMark: Equatable, Identifiable {
    let id: String
    let icon: ProcessIcon
    let app: String?
    let title: String

    static func line(_ steps: [ProcessStep]) -> [StepMark] {
        steps.reduce(into: []) { marks, step in
            if marks.last?.title != step.title { marks.append(StepMark(id: step.id, icon: step.icon, app: step.outsideApp, title: step.title)) }
        }
    }
}

struct BubbleQuote: Equatable {
    let targetId: String?
    let fromAgent: Bool
    let line: String
    var picked: PickedWords?
    var labeled = true

    static func missing() -> BubbleQuote {
        BubbleQuote(targetId: nil, fromAgent: false, line: L.text("chat.reply.missing"))
    }

    var label: String? {
        guard labeled, targetId != nil else { return nil }
        return L.text(fromAgent ? "chat.reply.toAgent" : "chat.reply.toOwner")
    }
}

enum BubbleDates {
    private static let parsed = TextMemo<Date?>(limit: 4000)

    static func date(_ committedAt: String) -> Date? {
        parsed.value(for: committedAt, make: Timestamp.parse)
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
    var pointed: PickedWords?
    var selecting: String?
    var picking: RoundPicking?
    var puttingBack = false
}

struct ApprovalCards: Equatable, Sendable {
    var pending: Set<String> = []
    var shown = true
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

    func rows(on page: ChatRowPage, marking deleted: DeletedRounds?, in threadId: String) -> [ChatRow] {
        guard let deleted, deleted.isGone(from: messages(in: threadId)) else { return page.rows }
        let placed = ChatRow.placing(deleted, in: page.rows, staysWithItsQuestion: transcriptIndex(in: threadId).staysWithItsQuestion)
        if page.hidesOlder, case .deleted = placed.first { return page.rows }
        return placed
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
        let cards = approvalPlaces(for: approvals, in: threadId, index: index)
        let browser = browserSpot(closed: closedBrowsers, in: threadId, index: index)
        let receipts = receipts(in: threadId)
        let receiptRows = receiptRows(in: threadId)
        var shown = Set<String>()
        let sent = acceptedMessages(in: threadId).filter { index.message($0.listedId) == nil && shown.insert($0.listedId).inserted }
        let queued = queuedMessages(in: threadId).filter { index.message($0.message.listedId) == nil && shown.insert($0.message.listedId).inserted }

        var rows = captions.reversed().map(ChatRow.caption)
        rows += queued.reversed().map(ChatRow.queued)
        rows += streamingRows(in: threadId).filter { !index.placesWriting(ofRun: $0) }.reversed().map(ChatRow.streaming)
        for message in sent.reversed() {
            rows.append(.awaiting(messageId: message.listedId))
            rows.append(.sent(message))
        }
        for position in index.entries.indices.reversed() {
            if enough(rows) { break }
            let row: ChatRow? = switch index.entries[position] {
            case let .message(message): stoodInFor.contains(message.messageId) ? nil : .message(message)
            case let .process(round): receipts[round.messageId]?.isOnItsWay == true ? nil : jobRow(round, in: threadId).map(ChatRow.job)
            case let .writing(runId): .streaming(runId: runId)
            }
            guard let row else { continue }
            rows += (cards[position] ?? []).reversed().map { .approvals(runId: $0, under: row.id) }
            if let browser, browser.position == position, browser.underItsStep { rows.append(browser.row) }
            if case let .message(message) = row, message.role == .owner, let receipt = receiptRows[message.messageId] {
                rows.append(.receipt(receipt))
            }
            if !Self.saidByItsCard(row, cards: cards[position] ?? [], pending: approvals.pending) { rows.append(row) }
            if let browser, browser.position == position, !browser.underItsStep { rows.append(browser.row) }
        }
        return rows
    }

    private static func saidByItsCard(_ row: ChatRow, cards: [String], pending: Set<String>) -> Bool {
        guard case let .job(job) = row, job.line == .waiting else { return false }
        return cards.contains(job.runId) && pending.contains(job.runId)
    }

    func rowModels(of rows: [ChatRow], in threadId: String, look: ChatRowLook) -> [ChatRowModel] {
        let index = transcriptIndex(in: threadId)
        let placed = BubbleLayout.place(ChatRow.entries(of: rows, in: index) { self.run($0, in: threadId)?.progress?.forMessageId })
        let receipts = receipts(in: threadId)
        let answered = ChatRow.answeredOptions(in: rows)
        let marks = RoundMark.marks(in: rows, picking: look.picking)
        let projects = ChatRow.latestProjects(in: rows)
        #if os(macOS)
        var runsWithSteps: Set<String> = []
        #endif
        let quotes = index.quotes
        let selecting = ChatRow.selecting(look.selecting, in: rows)
        return rows.map { row in
            var text: String?
            var quote: BubbleQuote?
            var hasSteps = false
            var steps: [StepMark] = []
            var online = true
            var substitution: ModelSubstitution?
            var choices: WordsChoices?
            var drawings: [String: MessageFile] = [:]
            switch row {
            case let .message(message):
                text = texts[message.contentRef]
                let finished = finishedSteps(of: message, in: threadId)
                hasSteps = finished != nil
                #if os(macOS)
                if let finished, let runId = message.runId, runsWithSteps.insert(runId).inserted { steps = StepMark.line(finished) }
                #endif
                if message.role == .agent { substitution = message.runId.flatMap { modelSubstitution(for: $0) } }
                if message.role == .owner { choices = receipts[message.messageId].map { self.choices(for: message.messageId, receipt: $0, in: threadId) } }
                if message.role == .owner, message.chosenFrom == nil { quote = self.quote(inside: text, in: threadId) }
                if message.role == .agent, let text { drawings = self.drawings(in: text, of: message, in: threadId) }
                if message.role == .agent { quote = quotes[message.messageId].flatMap { self.quote(ofQuestion: $0, in: threadId) } }
            case let .queued(item):
                quote = self.quote(inside: item.message.text, in: threadId)
                online = connection == .online
            case let .sent(message):
                quote = self.quote(inside: message.text, in: threadId)
            case let .streaming(runId):
                quote = quotes[runId].flatMap { self.quote(ofQuestion: $0, in: threadId) }
            case .receipt, .job, .awaiting, .approvals, .deleted, .browser, .caption:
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
                projects: messageId.flatMap { projects[$0] } ?? [],
                selecting: selecting == row.id,
                steps: steps,
                pointed: messageId != nil && messageId == look.flashing ? look.pointed : nil,
                mark: marks[row.id],
                puttingBack: look.puttingBack,
                substitution: substitution,
                choices: choices,
                drawings: drawings
            )
        }
    }

    func drawings(in text: String, of message: ThreadMessage, in threadId: String) -> [String: MessageFile] {
        guard text.contains("![") else { return [:] }
        var found: [String: MessageFile] = [:]
        for case let .drawing(drawing) in AnswerMarkdown.blocks(text) where found[drawing.source] == nil {
            found[drawing.source] = drawing.file(in: message.files) ?? messages(in: threadId).last { earlier in
                earlier.sequence < message.sequence && drawing.file(in: earlier.files) != nil
            }.flatMap { drawing.file(in: $0.files) }
        }
        return found
    }

    func finishedSteps(of message: ThreadMessage, in threadId: String) -> [ProcessStep]? {
        guard message.role == .agent, let runId = message.runId, status(ofRun: runId, in: threadId) == "completed" else { return nil }
        let steps = steps(ofRun: runId)
        return steps.isEmpty ? nil : steps
    }

    func quote(of message: ThreadMessage, picked: PickedWords? = nil) -> BubbleQuote {
        let raw = texts[message.contentRef] ?? ""
        let words = picked?.line(in: raw)
        return BubbleQuote(
            targetId: message.messageId,
            fromAgent: message.role == .agent,
            line: words ?? MessageReply.quoteLine(raw),
            picked: words == nil ? nil : picked
        )
    }

    private func quote(inside raw: String?, in threadId: String) -> BubbleQuote? {
        guard let raw else { return nil }
        let reply = MessageReply.split(raw)
        guard let target = reply.replyTo else { return nil }
        guard let original = message(target, in: threadId), original.role != .system, texts[original.contentRef] != nil else { return .missing() }
        return quote(of: original, picked: reply.picked)
    }

    private func quote(ofQuestion messageId: String, in threadId: String) -> BubbleQuote? {
        guard let question = message(messageId, in: threadId), let raw = texts[question.contentRef] else { return nil }
        return BubbleQuote(targetId: messageId, fromAgent: false, line: MessageReply.quoteLine(raw), labeled: false)
    }

    private func jobRow(_ round: TranscriptLayout.Round, in threadId: String) -> JobRow? {
        guard let told = run(round.runId, in: threadId)?.progress?.line else { return nil }
        let line = startedAgain[round.runId].map { ProcessLine.working(.init(activity: .preparing, startedAt: $0)) } ?? told
        let showsWriting = line.isAnswering && !offlineShown && streamingVisibleRuns[threadId]?.contains(round.runId) == true
        if showsWriting, round.answeredBelow == nil { return nil }
        if line == .done, hasOpenMatter(for: round.messageId) { return nil }
        let steps = steps(ofRun: round.runId)
        return JobRow(
            messageId: round.messageId,
            runId: round.runId,
            line: line,
            step: line.isUnderWay ? steps.last.flatMap { $0.isUnderWay ? $0 : nil } : nil,
            stoppedAt: line == .stopped ? steps.stoppedInBrowser?.said : nil,
            hasSteps: !steps.isEmpty,
            refusal: line.isFailed ? refusal(ofRun: round.runId, in: threadId) : nil,
            answeredBelow: line == .done || showsWriting ? round.answeredBelow : nil
        )
    }

    private func browserSpot(closed: Set<String>, in threadId: String, index: TranscriptIndex) -> BrowserSpot? {
        guard let runId = latestBrowserRun(in: threadId), !closed.contains(runId) else { return nil }
        let row = ChatRow.browser(runId: runId)
        if let line = index.line(ofRun: runId), let job = jobRow(line.round, in: threadId), job.line != .done {
            return BrowserSpot(position: line.position, underItsStep: true, row: row)
        }
        return index.firstAnswer(ofRun: runId).map { BrowserSpot(position: $0, underItsStep: false, row: row) }
    }

    private func approvalPlaces(for approvals: ApprovalCards, in threadId: String, index: TranscriptIndex) -> [Int: [String]] {
        guard approvals.shown else { return [:] }
        var places: [Int: [String]] = [:]
        for run in details[threadId]?.runs ?? [] where run.progress?.line == .waiting || approvals.pending.contains(run.runId) {
            guard let position = index.placeForApproval(of: run) else { continue }
            places[position, default: []].append(run.runId)
        }
        return places
    }
}
