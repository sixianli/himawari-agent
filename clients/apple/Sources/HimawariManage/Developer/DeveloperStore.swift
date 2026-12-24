import Foundation
import Observation

public struct DeveloperRoute: Hashable, Codable, Sendable {
    public let screen: String
    public let target: String?

    public init(screen: String, target: String? = nil) {
        self.screen = screen
        self.target = target
    }

    public static let home = DeveloperRoute(screen: "home")

    public func replaces(_ shown: DeveloperRoute) -> Bool {
        guard screen == shown.screen else { return false }
        return screen != "run" || subject == shown.subject
    }

    private var subject: Substring? {
        target?.split(separator: "|", maxSplits: 1).first
    }
}

public enum DeveloperTone: String, Decodable, Sendable {
    case ink, sub, red

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = DeveloperTone(rawValue: raw) ?? .ink
    }
}

public enum DeveloperRowIcon: String, Sendable {
    case chat, bolt, document, list, done, history, server
}

public struct DeveloperRow: Decodable, Sendable, Equatable {
    public let title: String
    public let titleTone: DeveloperTone
    public let detail: String?
    public let detailTone: DeveloperTone
    public let value: String?
    public let valueTone: DeveloperTone
    public let swatch: String?
    public let icon: String?
    public let bar: DeveloperShare?
    public let open: DeveloperRoute?
    public let reveal: DeveloperReveal?

    public var knownIcon: DeveloperRowIcon? { icon.flatMap(DeveloperRowIcon.init) }
}

public enum DeveloperJudgement: String, Decodable, Sendable {
    case good, bad, unsure

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = DeveloperJudgement(rawValue: raw) ?? .unsure
    }
}

public struct DeveloperVerdict: Decodable, Sendable, Equatable {
    public let judgement: DeveloperJudgement
    public let title: String
    public let detail: String?
}

public struct DeveloperTileChart: Decodable, Sendable, Equatable {
    public let style: String
    public let values: [Double?]
    public let earlier: Int
    public let minimum: Double
    public let maximum: Double
    public let target: Double?
    public let swatch: String
    public let spoken: String
}

public struct DeveloperTile: Decodable, Sendable, Equatable {
    public let title: String
    public let value: String
    public let valueTone: DeveloperTone
    public let suffix: String?
    public let caption: String?
    public let chart: DeveloperTileChart?
    public let open: DeveloperRoute
}

public struct DeveloperColumnSegment: Decodable, Sendable, Equatable {
    public let swatch: String
    public let value: Double
}

public struct DeveloperColumn: Decodable, Sendable, Equatable {
    public let label: String?
    public let spoken: String
    public let segments: [DeveloperColumnSegment]
    public let faded: Bool
    public let selected: Bool
    public let open: DeveloperRoute?
}

public struct DeveloperColumns: Decodable, Sendable, Equatable {
    public let title: String
    public let hint: String?
    public let maximum: Double
    public let format: String
    public let columns: [DeveloperColumn]
    public let legend: [DeveloperLegend]
}

public struct DeveloperReveal: Decodable, Sendable, Equatable {
    public let threadId: String
    public let messageId: String
}

public struct DeveloperTextMark: Decodable, Sendable, Equatable {
    public let start: Int
    public let length: Int
}

public struct DeveloperText: Decodable, Sendable, Equatable {
    public let label: String?
    public let body: String
    public let style: String
    public let mark: DeveloperTextMark?
}

public struct DeveloperBudgetPoint: Decodable, Sendable, Equatable {
    public let day: Int
    public let micros: Int64
}

public struct DeveloperBudgetLabel: Decodable, Sendable, Equatable {
    public let day: Int
    public let label: String
}

public struct DeveloperBudget: Decodable, Sendable, Equatable {
    public let days: Int
    public let actual: [DeveloperBudgetPoint]
    public let forecast: [DeveloperBudgetPoint]
    public let capMicros: Int64
    public let capRed: Bool
    public let labels: [DeveloperBudgetLabel]
}

public struct DeveloperHeadline: Decodable, Sendable, Equatable {
    public let value: String
    public let valueTone: DeveloperTone
    public let label: String
    public let sub: String?
    public let subTone: DeveloperTone
}

public struct DeveloperShare: Decodable, Sendable, Equatable {
    public let swatch: String
    public let share: Double
}

public struct DeveloperLegend: Decodable, Sendable, Equatable {
    public let swatch: String
    public let label: String
}

public struct DeveloperScatterPoint: Decodable, Sendable, Equatable {
    public let t: Int64
    public let ms: Int64
    public let lead: String?
    public let row: DeveloperRow

    public var usedTools: Bool { lead == "tool" }
}

public struct DeveloperScatter: Decodable, Sendable, Equatable {
    public let from: Int64
    public let to: Int64
    public let thresholdMs: Int64
    public let deploys: [Int64]
    public let legend: [DeveloperLegend]
    public let points: [DeveloperScatterPoint]
}

public struct DeveloperStackBar: Decodable, Sendable, Equatable {
    public let label: String?
    public let total: String?
    public let spoken: String
    public let scale: Double
    public let segments: [DeveloperShare]
}

public struct DeveloperStackHead: Decodable, Sendable, Equatable {
    public let left: String
    public let right: String?
}

public struct DeveloperStack: Decodable, Sendable, Equatable {
    public let head: DeveloperStackHead?
    public let bars: [DeveloperStackBar]
    public let legend: [DeveloperLegend]
    public let caption: String?
}

public struct DeveloperTick: Decodable, Sendable, Equatable {
    public let at: Double
    public let label: String
}

public struct DeveloperWaterfallBar: Decodable, Sendable, Equatable {
    public let left: Double
    public let width: Double
    public let swatch: String
    public let hatched: Bool
}

public struct DeveloperWaterfallRow: Decodable, Sendable, Equatable {
    public let name: String
    public let sub: String?
    public let depth: Int
    public let bars: [DeveloperWaterfallBar]
    public let marks: [Double]
    public let label: String?
    public let open: DeveloperRoute?
}

public struct DeveloperWaterfall: Decodable, Sendable, Equatable {
    public let ticks: [DeveloperTick]
    public let rows: [DeveloperWaterfallRow]
    public let legend: [DeveloperLegend]
}

public struct DeveloperContextItem: Decodable, Sendable, Equatable {
    public let name: String
    public let detail: String?
    public let tokens: String
    public let share: String
    public let width: Double?
    public let mark: String?
    public let open: DeveloperRoute?
    public let items: [DeveloperContextItem]

    private enum CodingKeys: String, CodingKey {
        case name, detail, tokens, share, width, mark, open, items
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        name = try container.decode(String.self, forKey: .name)
        detail = try container.decodeIfPresent(String.self, forKey: .detail)
        tokens = try container.decode(String.self, forKey: .tokens)
        share = try container.decode(String.self, forKey: .share)
        width = try container.decodeIfPresent(Double.self, forKey: .width)
        mark = try container.decodeIfPresent(String.self, forKey: .mark)
        open = try container.decodeIfPresent(DeveloperRoute.self, forKey: .open)
        items = try container.decodeIfPresent([DeveloperContextItem].self, forKey: .items) ?? []
    }
}

public struct DeveloperContextPart: Decodable, Sendable, Equatable {
    public let swatch: String
    public let name: String
    public let count: String?
    public let tokens: String
    public let share: String
    public let width: Double
    public let mark: String?
    public let facts: [DeveloperContextLine]?
    public let detail: String?
    public let items: [DeveloperContextItem]
}

public struct DeveloperContextFree: Decodable, Sendable, Equatable {
    public let tokens: String
    public let share: String
}

public struct DeveloperContextLine: Decodable, Sendable, Equatable {
    public let key: String
    public let value: String
}

public struct DeveloperContext: Decodable, Sendable, Equatable {
    public let used: String
    public let total: String
    public let parts: [DeveloperContextPart]
    public let free: DeveloperContextFree
    public let lines: [DeveloperContextLine]
}

public struct DeveloperPair: Decodable, Sendable, Equatable {
    public let key: String
    public let value: String
    public let valueTone: DeveloperTone
}

public struct DeveloperPoint: Decodable, Sendable, Equatable {
    public let t: Int64
    public let v: Double?
}

public struct DeveloperTimeline: Decodable, Sendable, Equatable {
    public let title: String?
    public let header: String?
    public let from: Int64
    public let to: Int64
    public let points: [DeveloperPoint]
    public let dots: Bool
    public let minimum: Double
    public let maximum: Double
    public let target: Double?
    public let redBelow: Double?
    public let redAbove: Double?
    public let format: String
    public let deploys: [Int64]

    public func isRed(_ value: Double) -> Bool {
        if let redAbove, value >= redAbove { return true }
        if let redBelow, value < redBelow { return true }
        return false
    }
}

public struct DeveloperFrame: Decodable, Sendable, Equatable {
    public let name: String
    public let location: String?
    public let own: Bool
}

public struct DeveloperPickerOption: Decodable, Sendable, Equatable {
    public let label: String
    public let selected: Bool
    public let open: DeveloperRoute
}

public enum DeveloperBlock: Decodable, Sendable, Equatable {
    case section(String)
    case card([DeveloperRow])
    case headline([DeveloperHeadline])
    case verdict(DeveloperVerdict)
    case tiles([DeveloperTile])
    case columns(DeveloperColumns)
    case pairs([DeveloperPair])
    case picker([DeveloperPickerOption])
    case scatter(DeveloperScatter)
    case stack(DeveloperStack)
    case timeline(DeveloperTimeline)
    case frames([DeveloperFrame])
    case text(DeveloperText)
    case waterfall(DeveloperWaterfall)
    case context(DeveloperContext)
    case budget(DeveloperBudget)
    case unknown(String)

    private enum Keys: String, CodingKey {
        case kind, title, rows, items, pairs, options, tiles, frames
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: Keys.self)
        let kind = try container.decode(String.self, forKey: .kind)
        switch kind {
        case "section": self = .section(try container.decode(String.self, forKey: .title))
        case "card": self = .card(try container.decode([DeveloperRow].self, forKey: .rows))
        case "headline": self = .headline(try container.decode([DeveloperHeadline].self, forKey: .items))
        case "verdict": self = .verdict(try DeveloperVerdict(from: decoder))
        case "tiles": self = .tiles(try container.decode([DeveloperTile].self, forKey: .tiles))
        case "columns": self = .columns(try DeveloperColumns(from: decoder))
        case "pairs": self = .pairs(try container.decode([DeveloperPair].self, forKey: .pairs))
        case "picker": self = .picker(try container.decode([DeveloperPickerOption].self, forKey: .options))
        case "scatter": self = .scatter(try DeveloperScatter(from: decoder))
        case "stack": self = .stack(try DeveloperStack(from: decoder))
        case "timeline": self = .timeline(try DeveloperTimeline(from: decoder))
        case "frames": self = .frames(try container.decode([DeveloperFrame].self, forKey: .frames))
        case "text": self = .text(try DeveloperText(from: decoder))
        case "waterfall": self = .waterfall(try DeveloperWaterfall(from: decoder))
        case "context": self = .context(try DeveloperContext(from: decoder))
        case "budget": self = .budget(try DeveloperBudget(from: decoder))
        default: self = .unknown(kind)
        }
    }
}

public struct DeveloperRange: Decodable, Sendable, Equatable {
    public let from: Int64
    public let to: Int64
}

public struct DeveloperScreen: Decodable, Sendable, Equatable {
    public let screen: String
    public let target: String?
    public let title: String
    public let range: DeveloperRange?
    public let blocks: [DeveloperBlock]

    public var route: DeveloperRoute { DeveloperRoute(screen: screen, target: target) }
}

public enum DeveloperPreset: String, CaseIterable, Hashable, Sendable {
    case hour, day, week, month, custom

    var span: TimeInterval? {
        switch self {
        case .hour: 3_600
        case .day: 86_400
        case .week: 7 * 86_400
        case .month: 30 * 86_400
        case .custom: nil
        }
    }

    static func covering(_ range: DeveloperRange) -> DeveloperPreset {
        let span = TimeInterval(range.to - range.from) / 1000
        return allCases.first { preset in
            preset.span.map { abs($0 - span) < 60 } ?? false
        } ?? .custom
    }
}

@MainActor
@Observable
public final class DeveloperStore {
    public enum Phase: Equatable {
        case loading
        case unsupported
        case loaded(DeveloperScreen)
        case failed
    }

    public private(set) var confirmed = false
    public private(set) var preset: DeveloperPreset?
    public private(set) var custom: DateInterval?
    public private(set) var revision = 0
    public private(set) var screens: [DeveloperRoute: Phase] = [:]

    @ObservationIgnored private let gateway: ManageGateway
    @ObservationIgnored private let now: () -> Date

    public init(gateway: ManageGateway, now: @escaping () -> Date = Date.init) {
        self.gateway = gateway
        self.now = now
    }

    public func phase(_ route: DeveloperRoute) -> Phase {
        screens[route] ?? .loading
    }

    public func load() async {
        await load(.home)
    }

    public func load(_ route: DeveloperRoute) async {
        do {
            let data = try await gateway.read(.v2, "developer.screen.read", payload: payload(route))
            let screen = try JSONDecoder().decode(Snapshot<DeveloperScreen>.self, from: data).payload
            confirmed = true
            screens[route] = .loaded(screen)
        } catch {
            if Task.isCancelled { return }
            if Self.notInstalled(error) {
                if route == .home { confirmed = false }
                screens[route] = .unsupported
            } else {
                screens[route] = .failed
            }
        }
    }

    public func choose(_ next: DeveloperPreset) {
        guard next != .custom, next != preset else { return }
        preset = next
        custom = nil
        revision += 1
    }

    public func choose(from start: Date, to end: Date) {
        guard start < end else { return }
        preset = .custom
        custom = DateInterval(start: start, end: end)
        revision += 1
    }

    private func payload(_ route: DeveloperRoute) -> JSONValue {
        let range: (from: Date?, to: Date?)
        if let custom, preset == .custom {
            range = (custom.start, custom.end)
        } else {
            range = (preset?.span.map { now().addingTimeInterval(-$0) }, nil)
        }
        let millis = { (date: Date) in JSONValue.number((date.timeIntervalSince1970 * 1000).rounded()) }
        return [
            "screen": .string(route.screen),
            "target": route.target.map(JSONValue.string) ?? .null,
            "from": range.from.map(millis) ?? .null,
            "to": range.to.map(millis) ?? .null,
        ]
    }

    static func notInstalled(_ error: Error) -> Bool {
        guard let error = error as? ManageGatewayError else { return false }
        switch error {
        case .unknownType, .notOnPhone: return true
        case .rejected(let status, _, _): return status == 501
        case .malformedResponse: return false
        }
    }
}
