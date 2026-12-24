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
        #expect(ChromeExtension.extensionId(manifest: Data(#"{"name":"no key"}"#.utf8)) == nil)
    }

    @Test func aFolderInstalledByAnOlderAppIsOutOfDateAsSoonAsAnyShippedFileDiffers() throws {
        let files = FileManager.default
        let root = files.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? files.removeItem(at: root) }
        let shipped = root.appendingPathComponent("shipped", isDirectory: true)
        let installed = root.appendingPathComponent("installed", isDirectory: true)
        let scripts = root.appendingPathComponent(ChromeExtension.pageScriptsName)
        func write(_ text: String, to file: URL) throws { try Data(text.utf8).write(to: file) }
        for folder in [shipped, installed] {
            try files.createDirectory(at: folder, withIntermediateDirectories: true)
            try write(#"{"version":"1.0.0"}"#, to: folder.appendingPathComponent("manifest.json"))
            try write("new", to: folder.appendingPathComponent("worker.js"))
        }
        let installedScripts = installed.appendingPathComponent(ChromeExtension.pageScriptsName)
        try write("read", to: scripts)
        try write("read", to: installedScripts)
        try write("left by Chrome", to: installed.appendingPathComponent(".DS_Store"))
        func current() -> Bool { ChromeExtension.isInstalled(at: installed, folder: shipped, pageScripts: scripts) }
        #expect(current())
        try write("old", to: installed.appendingPathComponent("worker.js"))
        #expect(!current())
        try write("new", to: installed.appendingPathComponent("worker.js"))
        try write("old", to: installedScripts)
        #expect(!current())
        try files.removeItem(at: installedScripts)
        #expect(!current())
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
