import XCTest
@testable import HimawariManage

final class HerOpeningTests: XCTestCase {
    func testEachNotificationLeadsToItsOwnPageAndItem() {
        let approval = HerOpening(.approvals(approvalId: "apr_1"))
        XCTAssertEqual(approval.pages, [.approvals])
        XCTAssertEqual(approval.approvalId, "apr_1")
        XCTAssertNil(approval.highlightedDevice)
        let device = HerOpening(.devices(highlighted: "dev_1"))
        XCTAssertEqual(device.pages, [.devices])
        XCTAssertEqual(device.highlightedDevice, "dev_1")
        XCTAssertNil(device.approvalId)
        let batch = HerOpening(.memoryBatch(["b1"]))
        XCTAssertEqual(batch.pages, [.memory])
        XCTAssertEqual(batch.memoryOpening, .batch(["b1"]))
        XCTAssertEqual(HerOpening(.doneActions).pages, [.doneActions])
        XCTAssertEqual(HerOpening(.owed(["o1"])).pages, [.owed, .owedThing("o1")])
        XCTAssertEqual(HerOpening(.owed(["o1", "o2"])).pages, [.owed])
        XCTAssertEqual(HerOpening(.dataExport).pages, [.yourData, .exportData])
        XCTAssertEqual(HerOpening(.models).pages, [.model])
        XCTAssertEqual(HerOpening(.skill("expense-report")).pages, [.skills, .skill("expense-report")])
    }

    func testTheSameNotificationTappedTwiceIsTwoOpenings() {
        XCTAssertNotEqual(HerOpening(.approvals(approvalId: "apr_1")), HerOpening(.approvals(approvalId: "apr_1")))
    }
}
