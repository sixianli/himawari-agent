import Foundation
import Testing
@testable import HimawariCore

@Suite struct HTMLCharsetTests {
    @Test func aPageInChineseThatNamesNoCharsetIsToldItIsUTF8() {
        #expect(HTMLCharset.mustBeTold(for: Data("<!doctype html><meta name=viewport><body>豌豆射手</body>".utf8)))
    }

    @Test(arguments: [
        "<!doctype html><meta charset=\"utf-8\"><body>豌豆射手</body>",
        "<META http-equiv=Content-Type content=\"text/html; CHARSET = utf-8\"><body>豌豆射手</body>",
        "\u{FEFF}<!doctype html><body>豌豆射手</body>",
        "<!doctype html><body>peashooter</body>",
    ])
    func aPageThatNamesItsCharsetOrNeedsNoneIsLeftAlone(_ page: String) {
        #expect(!HTMLCharset.mustBeTold(for: Data(page.utf8)))
    }

    @Test func aPageThatIsNotUTF8IsLeftToTheSystem() {
        #expect(!HTMLCharset.mustBeTold(for: Data("<body>".utf8) + Data([0xCD, 0xE3, 0xB6, 0xB9]) + Data("</body>".utf8)))
    }

    @Test func aCharsetNamedTooLateToBeReadDoesNotCount() {
        let page = "<!doctype html><!--" + String(repeating: "x", count: 1100) + "--><meta charset=utf-8><body>豌豆射手</body>"
        #expect(HTMLCharset.mustBeTold(for: Data(page.utf8)))
    }
}
