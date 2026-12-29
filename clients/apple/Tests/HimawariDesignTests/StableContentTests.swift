@testable import HimawariDesign
import SwiftUI
import XCTest

@MainActor
final class StableContentTests: XCTestCase {
    func testTheSameKeyKeepsTheSameBuilder() async throws {
        let kept = KeptBuilder<String, Text>()
        let first = kept.builder(for: "memory") { Text(verbatim: "1") }
        XCTAssertTrue(first === kept.builder(for: "memory") { Text(verbatim: "2") })
    }

    func testAChangedKeyUsesTheNewContent() async throws {
        let kept = KeptBuilder<String, Text>()
        let first = kept.builder(for: "memory") { Text(verbatim: "1") }
        let second = kept.builder(for: "settings") { Text(verbatim: "2") }
        XCTAssertFalse(first === second)
        XCTAssertEqual(second.build(), Text(verbatim: "2"))
    }
}
