import Foundation

public enum BubbleSpeaker: Sendable, Equatable {
    case her
    case owner
    case other
}

public struct BubbleEntry: Sendable, Equatable {
    public let id: String
    public let speaker: BubbleSpeaker?
    public let at: Date?
    public let stepAbove: String?

    public init(id: String, speaker: BubbleSpeaker?, at: Date?, stepAbove: String? = nil) {
        self.id = id
        self.speaker = speaker
        self.at = at
        self.stepAbove = stepAbove
    }

    public static func step(id: String) -> BubbleEntry {
        BubbleEntry(id: id, speaker: nil, at: nil)
    }

    public static func card(id: String, ofStep step: String) -> BubbleEntry {
        BubbleEntry(id: id, speaker: nil, at: nil, stepAbove: step)
    }
}

public enum BubbleGap: Sendable, Equatable {
    case none
    case inGroup
    case newSpeaker
    case aroundStep
    case underItsStep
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
        var lastSpeaker: BubbleSpeaker?
        for (index, entry) in entries.enumerated() {
            let gap: BubbleGap
            if index == 0 {
                gap = .none
            } else if times[index] != nil {
                gap = .newSpeaker
            } else if let step = entry.stepAbove, entries[index - 1].id == step {
                gap = .underItsStep
            } else if entry.speaker == nil {
                gap = lastSpeaker == .her ? .aroundStep : .newSpeaker
            } else if entries[index - 1].speaker == nil {
                gap = .aroundStep
            } else {
                gap = entry.speaker == lastSpeaker ? .inGroup : .newSpeaker
            }
            if let speaker = entry.speaker {
                lastSpeaker = speaker
            }
            placements[entry.id] = BubblePlacement(timeAbove: times[index], gapAbove: gap)
        }
        return placements
    }

    static func separators(_ entries: [BubbleEntry], calendar: Calendar) -> [Date?] {
        var times: [Date?] = Array(repeating: nil, count: entries.count)
        var previousAt: Date?
        for (index, entry) in entries.enumerated() {
            guard entry.speaker != nil, let at = entry.at else { continue }
            let startsSection = previousAt.map { at.timeIntervalSince($0) >= timeGap || !calendar.isDate(at, inSameDayAs: $0) } ?? true
            if startsSection {
                var anchor = index
                while anchor > 0, entries[anchor - 1].speaker == nil { anchor -= 1 }
                times[anchor] = at
            }
            previousAt = at
        }
        return times
    }
}
