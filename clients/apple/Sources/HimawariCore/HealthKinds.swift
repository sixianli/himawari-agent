import Foundation

public struct HealthKind: Sendable, Hashable, Identifiable {
    public enum Shape: Sendable, Hashable {
        case quantity
        case category(String)
        case assessment
        case characteristic
        case special(HealthSpecialKind)
    }

    public let id: String
    public let identifier: String
    public let shape: Shape
    public let group: String

    init(_ id: String, identifier: String, shape: Shape, group: String) {
        self.id = id
        self.identifier = identifier
        self.shape = shape
        self.group = group
    }

    public var hasDailyFigure: Bool {
        switch shape {
        case .characteristic, .special(.activitySummary): false
        case .quantity, .category, .assessment, .special: true
        }
    }

    public var valueNames: [Int: String] {
        guard case let .category(set) = shape else { return [:] }
        return HealthCatalog.categoryValues[set] ?? [:]
    }
}

extension HealthCatalog {
    public static let sleep = "sleepAnalysis"
    public static let steps = "stepCount"
    public static let workout = HealthSpecialKind.workout.rawValue

    static let shownFirst = [
        sleep, steps, "activeEnergyBurned", workout, "heartRate", "restingHeartRate",
        "heartRateVariabilitySDNN", "oxygenSaturation", "respiratoryRate", "bodyMass",
    ]

    public static let kinds: [HealthKind] = {
        let all = typed + HealthSpecialKind.allCases.map { HealthKind($0.rawValue, identifier: $0.rawValue, shape: .special($0), group: "") }
        return shownFirst.compactMap { id in all.first { $0.id == id } } + all.filter { !shownFirst.contains($0.id) }
    }()

    static let byId = Dictionary(uniqueKeysWithValues: kinds.map { ($0.id, $0) })
    static let positions = Dictionary(uniqueKeysWithValues: kinds.enumerated().map { ($0.element.id, $0.offset) })

    public static func kind(_ id: String) -> HealthKind? { byId[id] }
}
