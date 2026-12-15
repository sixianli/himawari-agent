import Foundation
import Testing
@testable import HimawariCore

@Suite struct ChromeExtensionTests {
    static let manifest = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()
        .appendingPathComponent("../../../chrome-extension/manifest.json")

    @Test func derivesTheExtensionIdChromeGivesTheUnpackedFolderFromItsKey() throws {
        let data = try Data(contentsOf: Self.manifest)
        #expect(ChromeExtension.extensionId(manifest: data) == "bjebjooiodoppljijdjilbfkmmpfamap")
        #expect(ChromeExtension.version(manifest: data) != nil)
        #expect(ChromeExtension.extensionId(manifest: Data(#"{"name":"no key"}"#.utf8)) == nil)
    }

    @Test func answersOnlyWhenChromeStartsItForThisExtension() {
        let id = "bjebjooiodoppljijdjilbfkmmpfamap"
        #expect(ChromeExtension.calledBy(arguments: ["/Applications/Himawari.app/Contents/MacOS/HimawariMac", "chrome-extension://\(id)/"], extensionId: id))
        #expect(!ChromeExtension.calledBy(arguments: ["/Applications/Himawari.app/Contents/MacOS/HimawariMac", "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/"], extensionId: id))
        #expect(!ChromeExtension.calledBy(arguments: ["chrome-extension://\(id)/"], extensionId: id))
        #expect(!ChromeExtension.calledByAnExtension(["/Applications/Himawari.app/Contents/MacOS/HimawariMac"]))
        #expect(ChromeExtension.calledByAnExtension(["HimawariMac", "chrome-extension://x/"]))
    }

    @Test func framesMessagesTheWayChromeNativeMessagingReadsThem() throws {
        let message = try ChromeExtension.answer(origin: URL(string: "https://himawari.example.com")!, token: "abc")
        let framed = ChromeExtension.framed(message)
        #expect(framed.prefix(4) == Data([UInt8(message.count), 0, 0, 0]))
        #expect(ChromeExtension.unframed(framed) == message)
        #expect(ChromeExtension.unframed(framed.prefix(framed.count - 1)) == nil)
        #expect(ChromeExtension.unframed(Data([0xFF, 0xFF, 0xFF, 0x7F])) == nil)
        let object = try JSONSerialization.jsonObject(with: message) as? [String: String]
        #expect(object == ["origin": "https://himawari.example.com", "token": "abc"])
    }

    @Test func registersTheAppAsTheHostOnlyThisExtensionMayStart() throws {
        let data = try ChromeExtension.hostManifest(executable: "/Applications/Himawari.app/Contents/MacOS/HimawariMac", extensionId: "bjebjooiodoppljijdjilbfkmmpfamap")
        let object = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(object["name"] as? String == ChromeExtension.hostName)
        #expect(object["type"] as? String == "stdio")
        #expect(object["path"] as? String == "/Applications/Himawari.app/Contents/MacOS/HimawariMac")
        #expect(object["allowed_origins"] as? [String] == ["chrome-extension://bjebjooiodoppljijdjilbfkmmpfamap/"])
    }
}
