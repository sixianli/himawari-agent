import Foundation
import Testing

@testable import HimawariCore

@Suite struct DeviceActionEvidenceTests {
    @Test func aMadeCalendarEventPutsItsEventIdAtTheTopOfTheEvidenceAndKeepsTheOldValues() throws {
        let made: JSONObject = ["eventId": .string("ev1"), "title": .string("t")]
        let before: JSONObject = ["title": .string("old")]
        let evidence = try #require(DeviceActionExecutor.evidence(made: made, before: before))
        #expect(evidence["eventId"] == .string("ev1"))
        #expect(evidence["done"] == .object(made))
        #expect(evidence["before"] == .object(before))
    }

    @Test func evidenceWithoutAnEventIdHasNoTopLevelEventId() throws {
        let evidence = try #require(DeviceActionExecutor.evidence(made: ["lines": .number(1)]))
        #expect(evidence["eventId"] == nil)
        #expect(DeviceActionExecutor.evidence(made: ["eventId": .string("")])?["eventId"] == nil)
    }
}
