import Foundation

public struct BrowserLiveAsk: Identifiable, Sendable, Equatable {
    public struct Choice: Identifiable, Sendable, Equatable {
        public let value: String
        public let label: String
        public let group: String?
        public let disabled: Bool
        public let selected: Bool

        public var id: String { value }
    }

    public struct Files: Sendable, Equatable {
        public let accept: [String]
        public let multiple: Bool
        public let maxBytes: Int
    }

    public enum Question: Sendable, Equatable {
        case choose([Choice])
        case moment(BrowserLiveMoment)
        case files(Files)
        case alert(String)
        case confirm(String)
        case prompt(String, typed: String)
    }

    public let id: String
    public let host: String
    public let box: BrowserLiveBox?
    public let question: Question

    public init(id: String, host: String, box: BrowserLiveBox?, question: Question) {
        self.id = id
        self.host = host
        self.box = box
        self.question = question
    }

    public var isDialog: Bool {
        switch question {
        case .alert, .confirm, .prompt: true
        case .choose, .moment, .files: false
        }
    }

    static func decode(_ object: [String: Any]) -> BrowserLiveAsk? {
        guard let id = object["id"] as? String, let kind = object["kind"] as? String,
              let question = question(kind, object)
        else { return nil }
        return BrowserLiveAsk(id: id, host: object["host"] as? String ?? "", box: BrowserLiveBox.decode(object["box"]), question: question)
    }

    private static func question(_ kind: String, _ object: [String: Any]) -> Question? {
        let message = object["message"] as? String ?? ""
        switch kind {
        case "choose":
            guard let options = object["options"] as? [[String: Any]] else { return nil }
            return .choose(options.compactMap(choice))
        case "file":
            guard let maxBytes = object["maxBytes"] as? Int else { return nil }
            let accept = (object["accept"] as? String ?? "")
                .split(separator: ",")
                .map { $0.trimmingCharacters(in: .whitespaces).lowercased() }
                .filter { !$0.isEmpty }
            return .files(Files(accept: accept, multiple: object["multiple"] as? Bool ?? false, maxBytes: maxBytes))
        case "alert":
            return .alert(message)
        case "confirm":
            return .confirm(message)
        case "prompt":
            return .prompt(message, typed: object["value"] as? String ?? "")
        default:
            guard let kind = BrowserLiveMoment.Kind(rawValue: kind) else { return nil }
            return .moment(BrowserLiveMoment(
                kind: kind,
                value: object["value"] as? String ?? "",
                min: object["min"] as? String ?? "",
                max: object["max"] as? String ?? ""
            ))
        }
    }

    private static func choice(_ option: [String: Any]) -> Choice? {
        guard let value = option["value"] as? String, let label = option["label"] as? String else { return nil }
        return Choice(
            value: value,
            label: label,
            group: option["group"] as? String,
            disabled: option["disabled"] as? Bool ?? false,
            selected: option["selected"] as? Bool ?? false
        )
    }
}

public struct BrowserLiveMoment: Sendable, Equatable {
    public enum Kind: String, Sendable {
        case date
        case time
        case dateTime = "datetime-local"
        case month
    }

    public static let pageZone = TimeZone(secondsFromGMT: 0) ?? .current

    public let kind: Kind
    public let chosen: Date?
    public let range: ClosedRange<Date>?

    public init(kind: Kind, value: String, min: String, max: String) {
        self.kind = kind
        chosen = Self.read(value, kind)
        let first = Self.read(min, kind)
        let last = Self.read(max, kind).map { Self.end(of: $0, kind) }
        if first == nil, last == nil {
            range = nil
        } else {
            let from = first ?? .distantPast
            let until = last ?? .distantFuture
            range = from <= until ? from...until : nil
        }
    }

    public func start(now: Date, in zone: TimeZone) -> Date {
        let wanted = chosen ?? now.addingTimeInterval(TimeInterval(zone.secondsFromGMT(for: now)))
        guard let range else { return wanted }
        return Swift.min(Swift.max(wanted, range.lowerBound), range.upperBound)
    }

    public func text(_ date: Date) -> String {
        let parts = Self.calendar.dateComponents([.year, .month, .day, .hour, .minute], from: date)
        let year = Self.padded(parts.year, 4)
        let month = Self.padded(parts.month, 2)
        let day = Self.padded(parts.day, 2)
        let time = "\(Self.padded(parts.hour, 2)):\(Self.padded(parts.minute, 2))"
        return switch kind {
        case .date: "\(year)-\(month)-\(day)"
        case .time: time
        case .dateTime: "\(year)-\(month)-\(day)T\(time)"
        case .month: "\(year)-\(month)"
        }
    }

    private static let calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = pageZone
        return calendar
    }()

    private static func padded(_ number: Int?, _ width: Int) -> String {
        let digits = String(number ?? 0)
        return String(repeating: "0", count: Swift.max(0, width - digits.count)) + digits
    }

    private static func read(_ text: String, _ kind: Kind) -> Date? {
        let halves = text.split(separator: "T", omittingEmptySubsequences: false)
        var parts = DateComponents()
        let day: Substring?
        let time: Substring?
        switch kind {
        case .date, .month:
            guard halves.count == 1 else { return nil }
            (day, time) = (halves[0], nil)
        case .time:
            guard halves.count == 1 else { return nil }
            (day, time) = (nil, halves[0])
        case .dateTime:
            guard halves.count == 2 else { return nil }
            (day, time) = (halves[0], halves[1])
        }
        if let day {
            let numbers = day.split(separator: "-").map { Int($0) }
            guard numbers.count == (kind == .month ? 2 : 3), !numbers.contains(nil) else { return nil }
            parts.year = numbers[0]
            parts.month = numbers[1]
            parts.day = kind == .month ? 1 : numbers[2]
        } else {
            (parts.year, parts.month, parts.day) = (2001, 1, 1)
        }
        if let time {
            let numbers = time.split(separator: ":").prefix(2).map { Int($0) }
            guard numbers.count == 2, !numbers.contains(nil) else { return nil }
            parts.hour = numbers[0]
            parts.minute = numbers[1]
        }
        return calendar.date(from: parts)
    }

    private static func end(of date: Date, _ kind: Kind) -> Date {
        let unit: Calendar.Component = switch kind {
        case .date: .day
        case .month: .month
        case .time, .dateTime: .minute
        }
        return calendar.date(byAdding: unit, value: 1, to: date)?.addingTimeInterval(-1) ?? date
    }
}

public struct BrowserLiveFile: Sendable, Equatable {
    public static let partBytes = 32 * 1024

    public let name: String
    public let data: Data

    public init(name: String, data: Data) {
        self.name = name
        self.data = data
    }

    public func parts() -> [(offset: Int, data: Data)] {
        guard !data.isEmpty else { return [(0, Data())] }
        return stride(from: 0, to: data.count, by: Self.partBytes).map { offset in
            let start = data.startIndex + offset
            return (offset, data[start..<min(start + Self.partBytes, data.endIndex)])
        }
    }
}
