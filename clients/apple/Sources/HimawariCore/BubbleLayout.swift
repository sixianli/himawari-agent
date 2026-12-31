import Foundation

public enum BubbleSpeaker: Sendable, Equatable {
    case her
    case owner
    case other
}

public struct BubbleEntry: Sendable, Equatable {
    public enum Matter: Sendable, Equatable {
        case about(String)
        case whateverIsAbove
    }

    public let id: String
    public let speaker: BubbleSpeaker?
    public let at: Date?
    public let matter: Matter
    public let staysWithItsQuestion: Bool

    public init(id: String, speaker: BubbleSpeaker?, at: Date?, matter: Matter = .whateverIsAbove, staysWithItsQuestion: Bool = false) {
        self.id = id
        self.speaker = speaker
        self.at = at
        self.matter = matter
        self.staysWithItsQuestion = staysWithItsQuestion
    }

    public static func line(id: String, matter: Matter = .whateverIsAbove) -> BubbleEntry {
        BubbleEntry(id: id, speaker: nil, at: nil, matter: matter)
    }
}

public enum BubbleGap: Sendable, Equatable, CaseIterable {
    case none
    case sameMatter
    case answer
    case newMatter
}

public struct BubblePlacement: Sendable, Equatable {
    public let timeAbove: Date?
    public let gapAbove: BubbleGap

    public init(timeAbove: Date?, gapAbove: BubbleGap) {
        self.timeAbove = timeAbove
        self.gapAbove = gapAbove
    }
}

public enum BubbleLayout {
    public static let timeGap: TimeInterval = 15 * 60

    public static func place(_ entries: [BubbleEntry], calendar: Calendar = .current) -> [String: BubblePlacement] {
        let times = separators(entries, calendar: calendar)
        var placements: [String: BubblePlacement] = [:]
        var matter: String?
        var lastSpeaker: BubbleSpeaker?
        for (index, entry) in entries.enumerated() {
            let own = switch entry.matter {
            case let .about(question): question
            case .whateverIsAbove: matter ?? entry.id
            }
            let gap: BubbleGap
            if index == 0 {
                gap = .none
            } else if times[index] != nil || own != matter {
                gap = .newMatter
            } else if let speaker = entry.speaker, let lastSpeaker, speaker != lastSpeaker {
                gap = .answer
            } else {
                gap = .sameMatter
            }
            matter = own
            if let speaker = entry.speaker { lastSpeaker = speaker }
            placements[entry.id] = BubblePlacement(timeAbove: times[index], gapAbove: gap)
        }
        return placements
    }

    static func separators(_ entries: [BubbleEntry], calendar: Calendar) -> [Date?] {
        var times: [Date?] = Array(repeating: nil, count: entries.count)
        var latest: Date?
        var day: DateInterval?
        for (index, entry) in entries.enumerated() {
            guard entry.speaker != nil, let at = entry.at else { continue }
            if entry.staysWithItsQuestion, day != nil {
                latest = latest.map { max($0, at) } ?? at
                continue
            }
            let sameDay = day.map { at >= $0.start && at < $0.end } ?? false
            let startsSection = latest.map { at.timeIntervalSince($0) >= timeGap || !sameDay } ?? true
            if !sameDay { day = calendar.dateInterval(of: .day, for: at) }
            if startsSection { times[index] = at }
            latest = latest.map { max($0, at) } ?? at
        }
        return times
    }
}
