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
        for row in rows {
            guard let round = row.roundId else { continue }
            marks[row.id] = RoundMark(round: round, picked: picking.rounds.contains(round), leads: row.messageId != nil && led.insert(round).inserted)
        }
        return marks
    }
}

extension ChatRow {
    var roundId: String? {
        switch self {
        case let .message(message): message.role == .system && message.runId == nil ? nil : ChatRounds.id(of: message)
        case let .process(runId, _, _, _, _), let .approvals(runId), let .browser(runId, _): runId
        case .streaming, .queued, .sent, .awaiting, .deleted: nil
        }
    }

    static func placing(_ deleted: DeletedRounds, in rows: [ChatRow]) -> [ChatRow] {
        var placed = rows
        let sequence: (ChatRow) -> Int? = { if case let .message(message) = $0 { message.sequence } else { nil } }
        var index: Int
        if let next = rows.firstIndex(where: { (sequence($0) ?? 0) > (deleted.sequence ?? .max) }) {
            index = next
            while index > 0, case let .process(runId, _, _, _, _) = rows[index - 1], runId == rows[next].roundId { index -= 1 }
        } else {
            index = (rows.lastIndex { sequence($0) != nil } ?? -1) + 1
        }
        placed.insert(.deleted(deleted.rounds), at: index)
        return placed
    }
}
