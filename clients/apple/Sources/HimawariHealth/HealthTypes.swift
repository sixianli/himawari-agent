#if canImport(HealthKit)
import HealthKit
import HimawariCore

public struct HealthSource: Sendable {
    public let kind: HealthKind
    public let type: HKObjectType

    public var sampleType: HKSampleType? { type as? HKSampleType }
}

public enum HealthTypes {
    public static let sources: [HealthSource] = HealthCatalog.kinds.compactMap { kind in
        guard let type = type(of: kind), !type.requiresPerObjectAuthorization() else { return nil }
        return HealthSource(kind: kind, type: type)
    }

    public static let readable: Set<HKObjectType> = Set(sources.map(\.type))
    public static let samples: [HKSampleType] = sources.filter(\.kind.hasDailyFigure).compactMap(\.sampleType)

    static let byId = Dictionary(uniqueKeysWithValues: sources.map { ($0.kind.id, $0) })

    public static func source(_ id: String) -> HealthSource? { byId[id] }

    static func type(of kind: HealthKind) -> HKObjectType? {
        switch kind.shape {
        case .quantity: return HKObjectType.quantityType(forIdentifier: HKQuantityTypeIdentifier(rawValue: kind.identifier))
        case .category: return HKObjectType.categoryType(forIdentifier: HKCategoryTypeIdentifier(rawValue: kind.identifier))
        case .characteristic: return HKObjectType.characteristicType(forIdentifier: HKCharacteristicTypeIdentifier(rawValue: kind.identifier))
        case .assessment: return HKObjectType.scoredAssessmentType(forIdentifier: HKScoredAssessmentTypeIdentifier(rawValue: kind.identifier))
        case let .special(special): return type(of: special)
        }
    }

    static func type(of special: HealthSpecialKind) -> HKObjectType {
        switch special {
        case .workout: return HKObjectType.workoutType()
        case .activitySummary: return HKObjectType.activitySummaryType()
        case .audiogramSample: return HKObjectType.audiogramSampleType()
        case .electrocardiogram: return HKObjectType.electrocardiogramType()
        case .stateOfMind: return HKObjectType.stateOfMindType()
        case .workoutRoute: return HKSeriesType.workoutRoute()
        case .heartbeatSeries: return HKSeriesType.heartbeat()
        }
    }
}
#endif
