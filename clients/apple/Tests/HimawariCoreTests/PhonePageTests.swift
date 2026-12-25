import Foundation
import Testing
@testable import HimawariCore

struct PhonePageTests {
    private func page(_ url: String, title: String = "Seats", text: String = "14A 14B") -> PhonePage? {
        URL(string: url).flatMap { PhonePage(title: title, url: $0, text: text) }
    }

    @Test func aPageHandedOverCarriesItsTitleAddressAndWords() throws {
        let shown = try #require(page("https://www.jal.co.jp/jp/ja/seats", title: " Seats\n", text: "\n14A 14B\n"))
        #expect(shown.fileName == "jal.co.jp.txt")
        #expect(shown.fileText == "Seats\n\nhttps://www.jal.co.jp/jp/ja/seats\n\n14A 14B")
        #expect(page("https://jal.co.jp/", title: "")?.fileText == "https://jal.co.jp/\n\n14A 14B")
    }

    @Test func theAddressLeavesOutWhatMayCarryASignIn() {
        #expect(page("https://me:secret@shop.example:8443/order?token=abc#key=def")?.address == "https://shop.example:8443/order")
    }

    @Test func aPageWithoutWordsOrOffTheWebIsNotHandedOver() {
        #expect(page("https://jal.co.jp/", text: " \n ") == nil)
        #expect(page("about:blank") == nil)
        #expect(page("file:///etc/hosts") == nil)
    }
}
