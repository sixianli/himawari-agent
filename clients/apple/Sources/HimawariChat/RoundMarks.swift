import HimawariCore

struct RoundPicking: Equatable {
    private(set) var rounds: Set<String>

    mutating func toggle(_ round: String) {
        if rounds.remove(round) == nil { rounds.insert(round) }
    }

    mutating func keep(_ present: Set<String>) {
        rounds.formIntersection(present)
    }
}

struct RoundMark: Equatable {
    let round: String
    let picked: Bool
    let leads: Bool

    static func marks(in rows: [ChatRow], picking: RoundPicking?) -> [String: RoundMark] {
        guard let picking else { return [:] }
        var led = Set<String>()
        var marks: [String: RoundMark] = [:]
        var rounds: [String: String] = [:]
        for row in rows {
            guard let round = row.asked.flatMap({ rounds[$0] }) ?? row.roundId else { continue }
            rounds[row.id] = round
            marks[row.id] = RoundMark(round: round, picked: picking.rounds.contains(round), leads: row.messageId != nil && led.insert(round).inserted)
        }
        return marks
    }
}

extension ChatRow {
    var roundId: String? {
        switch self {
        case let .message(message): message.role == .system && message.runId == nil ? nil : ChatRounds.id(of: message)
        case let .job(job): job.runId
        case let .approvals(runId, _), let .browser(runId): runId
        case .receipt, .streaming, .queued, .sent, .awaiting, .deleted, .caption: nil
        }
    }

    fileprivate var asked: String? {
        switch self {
        case let .job(job): Self.id(ofMessage: job.messageId)
        case let .receipt(receipt): Self.id(ofMessage: receipt.messageId)
        case let .approvals(_, above): above
        default: nil
        }
    }

    private var hangsUnderAMessage: Bool {
        switch self {
        case .receipt, .job, .approvals, .browser: true
        default: false
        }
    }

    static func placing(_ deleted: DeletedRounds, in rows: [ChatRow], staysWithItsQuestion: (_ messageId: String) -> Bool = { _ in false }) -> [ChatRow] {
        var placed = rows
        let sequence: (ChatRow) -> Int? = { if case let .message(message) = $0 { message.sequence } else { nil } }
        let index: Int
        if let next = rows.firstIndex(where: { row in (sequence(row) ?? 0) > (deleted.sequence ?? .max) && row.messageId.map(staysWithItsQuestion) != true }) {
            index = next
        } else {
            let after = (rows.lastIndex { sequence($0) != nil } ?? -1) + 1
            index = rows[after...].firstIndex { !$0.hangsUnderAMessage } ?? rows.count
        }
        placed.insert(.deleted(deleted.rounds), at: index)
        return placed
    }
}
