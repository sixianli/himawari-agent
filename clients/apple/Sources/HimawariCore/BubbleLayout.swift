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
    public let isReceipt: Bool

    public init(id: String, speaker: BubbleSpeaker?, at: Date?, stepAbove: String? = nil, isReceipt: Bool = false) {
        self.id = id
        self.speaker = speaker
        self.at = at
        self.stepAbove = stepAbove
        self.isReceipt = isReceipt
    }

    public static func receipt(id: String) -> BubbleEntry {
        BubbleEntry(id: id, speaker: nil, at: nil, isReceipt: true)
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
            } else if entry.isReceipt || entries[index - 1].isReceipt {
                gap = .none
            } else if let step = entry.stepAbove, entries[index - 1].id == step {
                gap = .underItsStep
            } else if entry.speaker == nil {
                gap = lastSpeaker == .her ? .aroundStep : .newSpeaker
            } else if entries[index - 1].speaker == nil, entry.speaker != .owner {
                gap = .aroundStep
            } else {
                gap = entry.speaker == entries[index - 1].speaker ? .inGroup : .newSpeaker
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
        var day: DateInterval?
        for (index, entry) in entries.enumerated() {
            guard entry.speaker != nil, let at = entry.at else { continue }
            let sameDay = day.map { at >= $0.start && at < $0.end } ?? false
            let startsSection = previousAt.map { at.timeIntervalSince($0) >= timeGap || !sameDay } ?? true
            if !sameDay { day = calendar.dateInterval(of: .day, for: at) }
            if startsSection { times[index] = at }
            previousAt = at
        }
        return times
    }
}
