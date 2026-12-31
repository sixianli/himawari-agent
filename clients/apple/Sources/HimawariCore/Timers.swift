import Foundation

public struct OwnerTimer: Decodable, Sendable, Equatable, Identifiable {
    public enum Kind: String, Decodable, Sendable, CaseIterable {
        case reminder
        case recurring
        case followUp = "follow_up"
        case condition
    }

    public enum CreatedBy: String, Decodable, Sendable {
        case owner, agreed
        case her = "self"
    }

    public enum Status: String, Decodable, Sendable {
        case active, paused, cancelled, finished
    }

    public enum Action: String, Sendable {
        case pause, resume, cancel
    }

    public struct LastResult: Decodable, Sendable, Equatable {
        public let text: String
        public let at: Date

        public init(text: String, at: Date) {
            self.text = text
            self.at = at
        }
    }

    public enum Repeats: Decodable, Sendable, Equatable {
        case day
        case year
        case minutes(Int)
        case other

        private enum CodingKeys: String, CodingKey {
            case every, minutes
        }

        public init(from decoder: any Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            let minutes = try container.decodeIfPresent(Int.self, forKey: .minutes)
            switch (try container.decode(String.self, forKey: .every), minutes) {
            case ("day", _): self = .day
            case ("year", _): self = .year
            case let ("minutes", minutes?): self = .minutes(minutes)
            default: self = .other
            }
        }
    }

    public let timerId: String
    public let kind: Kind
    public let title: String?
    public let task: String
    public let ownerWords: String?
    public let schedule: String
    public let repeats: Repeats?
    public let createdBy: CreatedBy
    public var status: Status
    public let nextAt: Date?
    public let lastAt: Date?
    public let runCount: Int
    public let spentMicros: Int
    public let runBudgetMicros: Int?
    public let lastResult: LastResult?
    public let createdAt: Date
    public let condition: String?
    public let checkEveryMinutes: Int?
    public var id: String { timerId }

    public init(
        timerId: String,
        kind: Kind,
        title: String? = nil,
        task: String,
        ownerWords: String? = nil,
        schedule: String,
        repeats: Repeats? = nil,
        createdBy: CreatedBy,
        status: Status = .active,
        nextAt: Date? = nil,
        lastAt: Date? = nil,
        runCount: Int = 0,
        spentMicros: Int = 0,
        runBudgetMicros: Int? = nil,
        lastResult: LastResult? = nil,
        createdAt: Date,
        condition: String? = nil,
        checkEveryMinutes: Int? = nil
    ) {
        self.timerId = timerId
        self.kind = kind
        self.title = title
        self.task = task
        self.ownerWords = ownerWords
        self.schedule = schedule
        self.repeats = repeats
        self.createdBy = createdBy
        self.status = status
        self.nextAt = nextAt
        self.lastAt = lastAt
        self.runCount = runCount
        self.spentMicros = spentMicros
        self.runBudgetMicros = runBudgetMicros
        self.lastResult = lastResult
        self.createdAt = createdAt
        self.condition = condition
        self.checkEveryMinutes = checkEveryMinutes
    }

    public var name: String {
        if let title = title?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty { return title }
        return task.split(whereSeparator: \.isNewline).lazy
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .first { !$0.isEmpty } ?? ""
    }

    public var ownerWordLines: [String] {
        guard let ownerWords else { return [] }
        return ownerWords.split(whereSeparator: \.isNewline).compactMap { line in
            var text = line.trimmingCharacters(in: .whitespaces)
            if text.hasPrefix("- ") { text.removeFirst(2) } else if text.hasPrefix("-") { text.removeFirst() }
            text = text.trimmingCharacters(in: .whitespaces)
            return text.isEmpty ? nil : text
        }
    }

    public var canPause: Bool { kind != .reminder && kind != .condition }
    public var isShown: Bool { status == .active || status == .paused }
}

public struct TimersSnapshot: Decodable, Sendable, Equatable {
    public let timers: [OwnerTimer]
    public let generatedAt: Date

    public init(timers: [OwnerTimer], generatedAt: Date) {
        self.timers = timers
        self.generatedAt = generatedAt
    }

    public static func decode(_ data: Data) throws -> TimersSnapshot {
        struct Envelope: Decodable { let payload: TimersSnapshot }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom(DeviceAPI.timestamp)
        return try decoder.decode(Envelope.self, from: data).payload
    }
}

public struct TimerGroup: Sendable, Equatable, Identifiable {
    public enum Stage: Sendable, CaseIterable {
        case next
        case waiting
        case paused
    }

    public let stage: Stage
    public let timers: [OwnerTimer]
    public var id: Stage { stage }
}

public struct TimerDay: Sendable, Equatable, Identifiable {
    public let day: Date
    public let timers: [OwnerTimer]
    public var id: Date { day }
}

public enum TimerList {
    public static func days(_ timers: [OwnerTimer], calendar: Calendar) -> [TimerDay] {
        var days: [TimerDay] = []
        for timer in ordered(timers) {
            guard let next = timer.nextAt else { continue }
            let day = calendar.startOfDay(for: next)
            if let last = days.last, last.day == day {
                days[days.count - 1] = TimerDay(day: day, timers: last.timers + [timer])
            } else {
                days.append(TimerDay(day: day, timers: [timer]))
            }
        }
        return days
    }

    public static func groups(_ timers: [OwnerTimer]) -> [TimerGroup] {
        let staged = Dictionary(grouping: timers.filter(\.isShown), by: stage)
        return TimerGroup.Stage.allCases.compactMap { stage in
            staged[stage].map { TimerGroup(stage: stage, timers: ordered($0)) }
        }
    }

    private static func stage(_ timer: OwnerTimer) -> TimerGroup.Stage {
        if timer.status == .paused { return .paused }
        return timer.kind == .condition ? .waiting : .next
    }

    public static func ordered(_ timers: [OwnerTimer]) -> [OwnerTimer] {
        let active = timers.filter { $0.status == .active }.sorted { left, right in
            switch (left.nextAt, right.nextAt) {
            case let (l?, r?): l < r
            case (.some, nil): true
            case (nil, .some): false
            case (nil, nil): left.createdAt > right.createdAt
            }
        }
        let paused = timers.filter { $0.status == .paused }.sorted { $0.createdAt > $1.createdAt }
        return active + paused
    }

    public static func upcoming(_ timers: [OwnerTimer], after now: Date, calendar: Calendar) -> [OwnerTimer] {
        let ahead = ordered(timers).filter { timer in
            guard timer.status == .active, timer.kind != .condition, let next = timer.nextAt else { return false }
            return next > now
        }
        guard let dayAfterTomorrow = calendar.date(byAdding: .day, value: 2, to: calendar.startOfDay(for: now)) else { return Array(ahead.prefix(1)) }
        let soon = ahead.filter { timer in timer.nextAt.map { $0 < dayAfterTomorrow } ?? false }
        return soon.isEmpty ? Array(ahead.prefix(1)) : soon
    }
}
