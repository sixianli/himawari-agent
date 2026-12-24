#if canImport(HealthKit)
import Foundation
import HealthKit
import HimawariCore
import Testing
@testable import HimawariHealth

@Suite struct HealthTypesTests {
    @Test func everyKindInTheListIsKnownToTheSystem() {
        let known = Set(HealthTypes.sources.map(\.kind.id))
        #expect(HealthCatalog.kinds.map(\.id).filter { !known.contains($0) }.isEmpty)
        #expect(HealthTypes.readable.count == HealthCatalog.kinds.count)
    }

    @Test func nothingThatNeedsItsOwnPermissionPageIsAskedFor() {
        #expect(HealthTypes.readable.filter { $0.requiresPerObjectAuthorization() }.isEmpty)
        #expect(HealthTypes.readable.filter { $0 is HKCorrelationType || $0 is HKClinicalType || $0 is HKDocumentType }.isEmpty)
    }

    @Test func aSleepSampleKeepsItsStageAndLength() {
        let start = Date(timeIntervalSince1970: 1_798_000_000)
        let sample = HKCategorySample(type: HKCategoryType(.sleepAnalysis), value: HKCategoryValueSleepAnalysis.asleepREM.rawValue, start: start, end: start.addingTimeInterval(600))
        let span = HealthReader.span(sample)
        #expect(span.value == HKCategoryValueSleepAnalysis.asleepREM.rawValue)
        #expect(span.end.timeIntervalSince(span.start) == 600)
        #expect(HealthFigures.isAsleep(span.value))
        #expect(!HealthFigures.isAsleep(HKCategoryValueSleepAnalysis.inBed.rawValue))
    }

    @Test func percentagesAreShownOutOfAHundredAndAWrongUnitGivesNothing() {
        let oxygen = HKQuantity(unit: .percent(), doubleValue: 0.97)
        #expect(HealthReader.number(oxygen, in: .percent()) == 97)
        #expect(HealthReader.number(oxygen, in: .gram()) == nil)
        #expect(HealthReader.number(nil, in: .gram()) == nil)
    }

    @Test func aLockedPhoneIsToldApartFromOtherFailures() {
        #expect(HealthReadError(HKError(.errorDatabaseInaccessible)) == .locked)
        #expect(HealthReadError(HKError(.errorInvalidArgument)) == .failed(code: HKError.Code.errorInvalidArgument.rawValue))
    }
}
#endif
