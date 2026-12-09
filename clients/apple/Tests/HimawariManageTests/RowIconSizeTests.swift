import HimawariCore
import HimawariDesign
@testable import HimawariManage
import XCTest

final class RowIconSizeTests: XCTestCase {
    private func checkLineIcons(_ names: [IconName]) {
        for name in names {
            XCTAssertTrue(name.drawnFromTabler, "\(name.rawValue) is not one of the line icons drawn on the shared 24 grid")
            XCTAssertFalse(IconName.systemGlyphs.contains(name), name.rawValue)
        }
    }

    func testEveryFileTypeIconIsALineIcon() {
        let names = FileType.icons
        XCTAssertTrue(names.contains(.filePdf))
        XCTAssertTrue(names.contains(.photo))
        XCTAssertTrue(names.contains(.fileGeneric))
        checkLineIcons(names)
    }

    func testEverySettingsEntryDrawsALineIcon() {
        checkLineIcons(HerEntry.allCases.map(\.icon))
    }
}
