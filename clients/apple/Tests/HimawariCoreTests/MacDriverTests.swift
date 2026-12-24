import Foundation
import Testing
@testable import HimawariCore

@Suite struct MacDriverTests {
    static let setup = MacDriverSetup(
        executable: URL(fileURLWithPath: "/Applications/HimawariMac.app").appendingPathComponent(MacDriverSetup.embeddedPath),
        hostBundleId: "win.siyi.himawari.mac",
        apps: ["com.apple.TextEdit"],
        tools: ["launch_app", "click"],
        minutes: 30
    )

    @Test func onlyTheGrantedAppsAndToolsAreWrittenIntoTheManifest() throws {
        let data = try JSONEncoder().encode(Self.setup.manifest)
        let manifest = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        let resources = try #require(manifest["resources"] as? [String: Any])
        let apps = try #require(resources["apps"] as? [[String: Any]])
        #expect(manifest["version"] as? Int == 3)
        #expect(manifest["expires_after"] as? String == "30m")
        #expect((manifest["allow"] as? [String: Any])?["tools"] as? [String] == ["launch_app", "click"])
        #expect(apps.map { $0["bundle_id"] as? String } == ["com.apple.TextEdit"])
        #expect((resources["desktop"] as? [String: Any])?["display"] as? Bool == false)
    }

    @Test func turnsOffUsageStatisticsAndUpdateChecksAndHandsOverNoSecretsFromTheApp() {
        let environment = Self.setup.environment(manifestFile: URL(fileURLWithPath: "/tmp/m.json"), inheriting: ["HOME": "/Users/a", "HIMAWARI_TOKEN": "secret", "CUA_DRIVER_PERMISSION_MODE": "standard"])
        #expect(environment["CUA_DRIVER_RS_TELEMETRY_ENABLED"] == "0")
        #expect(environment["CUA_DRIVER_RS_UPDATE_CHECK"] == "0")
        #expect(environment["CUA_DRIVER_PERMISSION_MODE"] == "bounded")
        #expect(environment["HOME"] == "/Users/a")
        #expect(environment["HIMAWARI_TOKEN"] == nil)
    }

    @Test func readsAnAnswerThatArrivesInPiecesAndSkipsWhatIsNotOne() {
        var lines = MacDriverLines()
        let whole = #"{"jsonrpc":"2.0","id":4,"result":{"content":[{"type":"text","text":"no"}],"isError":true,"structuredContent":{"code":"permission_denied"}}}"# + "\n\n"
        let half = whole.utf8.count / 2
        #expect(lines.add(Data(whole.utf8.prefix(half))).isEmpty)
        let complete = lines.add(Data(whole.utf8.suffix(whole.utf8.count - half)) + Data(#"{"method":"notifications/x"}"#.utf8))
        #expect(complete.map(MacDriverReply.init(line:)) == [.answer(id: 4, MacDriverAnswer(failed: true, text: "no", details: ["code": .string("permission_denied")]))])
        #expect(lines.add(Data("\n".utf8)).map(MacDriverReply.init(line:)) == [.other])
        #expect(MacDriverReply(line: Data(#"{"id":5,"error":{"code":-32602,"message":"bad"}}"#.utf8)) == .problem(id: 5, "bad"))
    }

    @Test func readsWindowsAndElementsAndTheTitleWithoutScreenRecording() throws {
        let details = try JSONDecoder().decode(JSONObject.self, from: Data(#"""
        {"windows":[{"window_id":4294967000,"pid":7},{"window_id":81,"pid":412,"title":"","bounds":{"x":10,"y":20,"width":600,"height":400.5}}],
         "elements":[{"role":"AXWindow","depth":0,"label":"a.txt"},{"role":"AXTextArea","depth":2,"element_token":"s00000001:3","label":"text","value":"hi","frame":{"x":1,"y":2,"w":3,"h":4}},{"role":"AXGroup","depth":1},{"depth":1}]}
        """#.utf8))
        let answer = MacDriverAnswer(failed: false, text: "", details: details)
        #expect(answer.windows.map(\.id) == [4_294_967_000, 81])
        #expect(answer.windowTitle == "a.txt")
        #expect(answer.windows.last?.frame == MacFrame(x: 10, y: 20, width: 600, height: 400.5))
        #expect(answer.elements.map(\.role) == ["AXWindow", "AXTextArea", "AXGroup"])
        #expect(answer.elements[1].token == "s00000001:3")
        #expect(answer.elements[1].frame == MacFrame(x: 1, y: 2, width: 3, height: 4))
    }

    @Test func saysSoWhenThisAppCarriesNoDriver() async {
        await #expect(throws: MacDriverFailure.notInThisApp) {
            _ = try await MacDriver.start(MacDriverSetup(executable: URL(fileURLWithPath: "/nonexistent/cua-driver"), hostBundleId: "x", apps: [], tools: [], minutes: 1), clientVersion: "1")
        }
    }

    @Test func aDriverThatDiesAtOnceIsReportedInsteadOfWaitedFor() async {
        let clock = ContinuousClock()
        let started = clock.now
        await #expect(throws: MacDriverFailure.self) {
            _ = try await MacDriver.start(MacDriverSetup(executable: URL(fileURLWithPath: "/usr/bin/false"), hostBundleId: "x", apps: [], tools: [], minutes: 1), clientVersion: "1", within: .seconds(60))
        }
        #expect(clock.now - started < .seconds(30))
    }

    @Test(.enabled(if: ProcessInfo.processInfo.environment["HIMAWARI_TEST_CUA_DRIVER"] != nil))
    func theRealDriverAnswersRefusesWhatIsNotGrantedAndIsGoneAfterStop() async throws {
        let path = try #require(ProcessInfo.processInfo.environment["HIMAWARI_TEST_CUA_DRIVER"])
        let driver = try await MacDriver.start(MacDriverSetup(executable: URL(fileURLWithPath: path), hostBundleId: "win.siyi.himawari.mac", apps: ["com.apple.TextEdit"], tools: ["launch_app", "check_permissions"], minutes: 5), clientVersion: "1")
        let permissions = try await driver.call("check_permissions")
        #expect(!permissions.failed)
        let app = try await driver.call("launch_app", ["bundle_id": .string("com.apple.Notes")])
        #expect(app.failed && app.code == "permission_denied")
        let tool = try await driver.call("click", ["pid": .number(1)])
        #expect(tool.failed && tool.code == "permission_denied")
        await driver.stop()
        #expect(kill(driver.pid, 0) != 0)
        await #expect(throws: MacDriverFailure.self) { _ = try await driver.call("check_permissions") }
    }
}
