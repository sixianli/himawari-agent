import Foundation
@testable import HimawariCore
import Testing

@Suite struct SeenFrameTests {
    private let whole = CGSize(width: 1080, height: 1920)

    @Test func onlyTheMiddleTheWindowShowsIsSent() {
        #expect(SeenFrame.shown(of: whole, aspect: 1080.0 / 960) == CGRect(x: 0, y: 480, width: 1080, height: 960))
        #expect(SeenFrame.shown(of: whole, aspect: 0.5) == CGRect(x: 60, y: 0, width: 960, height: 1920))
        #expect(SeenFrame.shown(of: whole, aspect: 1080.0 / 1920) == CGRect(origin: .zero, size: whole))
    }

    @Test(arguments: [(90.0, 0), (180.0, 1), (270.0, 2), (0.0, 3), (360.0, 3)])
    func aPhoneHeldAnotherWayTurnsThePictureUpright(degrees: Double, quarters: Int) {
        #expect(SeenFrame.clockwiseQuarters(levelAt: degrees) == quarters)
    }
}
