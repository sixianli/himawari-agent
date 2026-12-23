import HimawariCore

public struct ChatExchange: Equatable, Sendable {
    public let answer: String?
    public let openRunId: String?

    init?(_ messageId: String, in detail: ThreadDetail, streaming: (runId: String, text: String)?, text: (String) -> String?) {
        guard let asked = detail.messages.first(where: { $0.messageId == messageId }) else { return nil }
        let first = asked.runId.flatMap { asked in detail.runs.firstIndex { $0.runId == asked } } ?? detail.runs.endIndex
        let following = detail.runs[first...]
        let replies = detail.messages.filter { $0.role == .agent && $0.sequence > asked.sequence }
        let answering = replies.first?.runId ?? streaming.flatMap { live in following.first { $0.runId == live.runId }?.runId }
        var pieces = replies.filter { $0.runId == answering }.compactMap { text($0.contentRef) }
        let settled = following.contains { $0.runId == answering && ProcessLine.terminalRunStatuses.contains($0.status) }
        if let streaming, streaming.runId == answering, pieces.isEmpty || !settled { pieces.append(streaming.text) }
        let whole = pieces.joined(separator: "\n\n")
        answer = whole.isEmpty ? nil : whole
        openRunId = following.first { !ProcessLine.terminalRunStatuses.contains($0.status) }?.runId
    }
}
