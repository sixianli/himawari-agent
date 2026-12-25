#if os(macOS)
import AppKit
import XCTest
@testable import HimawariMacUI

@MainActor
final class MacWindowVisibilityTests: XCTestCase {
    func testOnlyAChangeIsPassedOn() {
        var seen = false
        var heard: [Bool] = []
        let visibility = MacWindowVisibility(isSeen: { seen }, changed: { heard.append($0) })
        visibility.update()
        XCTAssertEqual(heard, [])
        seen = true
        visibility.update()
        visibility.update()
        seen = false
        visibility.update()
        XCTAssertEqual(heard, [true, false])
    }

    func testTheMenuBarIconAloneIsNotAWindowTheOwnerIsLookingAt() throws {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        defer { NSStatusBar.system.removeStatusItem(item) }
        let icon = try XCTUnwrap(item.button?.window)
        XCTAssertFalse(MacWindowVisibility.showsContent(icon))
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 200, height: 200), styleMask: [.titled], backing: .buffered, defer: true)
        XCTAssertTrue(MacWindowVisibility.showsContent(window))
    }
}
#endif
