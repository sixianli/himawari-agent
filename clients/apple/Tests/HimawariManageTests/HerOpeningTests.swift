import XCTest
@testable import HimawariManage

final class HerOpeningTests: XCTestCase {
    func testEachNotificationLeadsToItsOwnPageAndItem() {
        let approval = HerOpening(.approvals(approvalId: "apr_1"))
        XCTAssertEqual(approval.page, .approvals)
        XCTAssertEqual(approval.approvalId, "apr_1")
        XCTAssertNil(approval.highlightedDevice)
        let device = HerOpening(.devices(highlighted: "dev_1"))
        XCTAssertEqual(device.page, .devices)
        XCTAssertEqual(device.highlightedDevice, "dev_1")
        XCTAssertNil(device.approvalId)
        let batch = HerOpening(.memoryBatch(["b1"]))
        XCTAssertEqual(batch.page, .memory)
        XCTAssertEqual(batch.memoryOpening, .batch(["b1"]))
        XCTAssertEqual(HerOpening(.doneActions).page, .doneActions)
        XCTAssertEqual(HerOpening(.models).page, .model)
    }

    func testTheSameNotificationTappedTwiceIsTwoOpenings() {
        XCTAssertNotEqual(HerOpening(.approvals(approvalId: "apr_1")), HerOpening(.approvals(approvalId: "apr_1")))
    }
}
