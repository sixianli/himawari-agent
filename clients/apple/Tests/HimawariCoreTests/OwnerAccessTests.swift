import XCTest
@testable import HimawariCore

final class OwnerAccessTests: XCTestCase {
    private let readOnly: Set<String> = ["calendar.read"]

    func testAnActionThatOnlyReadsCountsAsViewingAndAnyOtherAsChanging() {
        XCTAssertEqual(
            OwnerAccess.onDevice(sense: .off, permission: .authorized, allowedActions: ["calendar.read"], readOnlyActions: readOnly),
            OwnerAccess(reads: true)
        )
        XCTAssertEqual(
            OwnerAccess.onDevice(sense: .off, permission: .authorized, allowedActions: ["calendar.read", "calendar.create"], readOnlyActions: readOnly),
            OwnerAccess(reads: true, changes: true)
        )
    }

    func testNothingIsAllowedWhileIPhoneRefuses() {
        for status in [DevicePermissionStatus.denied, .notDetermined, .unavailable] {
            XCTAssertTrue(OwnerAccess.onDevice(sense: .off, permission: status, allowedActions: ["calendar.read", "calendar.create"], readOnlyActions: readOnly).isNothing)
        }
        XCTAssertTrue(OwnerAccess.onDevice(sense: .off, permission: .authorized, allowedActions: [], readOnlyActions: readOnly).isNothing)
    }

    func testASwitchedOnSenseCanViewWithoutAnyAction() {
        XCTAssertEqual(OwnerAccess.onDevice(sense: .on, permission: nil, allowedActions: [], readOnlyActions: []), OwnerAccess(reads: true))
        XCTAssertTrue(OwnerAccess.onDevice(sense: .systemDenied, permission: nil, allowedActions: [], readOnlyActions: []).isNothing)
    }

    func testWhatTheServerDoesNotKnowIsNotShownAsNothingAllowed() {
        XCTAssertNil(OwnerAccess(granted: nil))
        XCTAssertNil(OwnerAccess(granted: []))
        XCTAssertEqual(OwnerAccess(granted: ["read", "send"]), OwnerAccess(reads: true, sends: true))
    }
}
