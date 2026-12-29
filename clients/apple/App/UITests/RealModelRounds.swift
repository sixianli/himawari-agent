import Foundation
import XCTest

@MainActor
final class RealModelRounds: XCTestCase {
    private static let earlier = [
        "我上周膝盖刚做完半月板手术，医生说三个月内别走陡坡和台阶。",
        "记住了，三个月内出门我都挑平路。祝你恢复顺利。",
        "这本讲时间管理的书值得看吗？",
        "前五章讲方法，值得看；后面多是例子，可以跳过。",
        "附近有自行车店吗？",
        "车站南口有一家，周三休息。",
        "把这句话翻成英文：会议改到下午三点。",
        "The meeting has been moved to 3 p.m.",
    ]

    private var backend: EndToEndBackend!
    private var app: XCUIApplication!

    override func setUp() async throws {
        continueAfterFailure = false
        backend = try EndToEndBackend.fromEnvironment()
        let origin = try await backend.serverOrigin()
        app = XCUIApplication.himawari(passkeyOrigin: origin)
        app.launch()
        try await app.signInIfNeeded(backend: backend, origin: origin)
        SystemAlerts.allow(within: 5)
        app.discardUnsentMessage()
    }

    func testAnEarlierConversationComesBackOnlyWhenItMatters() async throws {
        let indexed = try await backend.seedEarlierConversation(Self.earlier, daysAgo: 7)
        XCTAssertEqual(indexed, Self.earlier.count / 2)

        try await ask("周末想去爬山，去哪好？")
        let brought = try await backend.attachedEarlierConversations()
        attachScreenshot("hike", app: app)
        XCTAssertEqual(brought.count, 1, "brought: \(brought)")
        XCTAssertTrue(brought.first?.contains("膝盖") == true, "brought: \(brought)")

        try await ask("好的")
        let afterOkay = try await backend.attachedEarlierConversations()
        attachScreenshot("okay", app: app)
        XCTAssertEqual(afterOkay, [], "a plain okay brought earlier conversations back")
    }

    private func ask(_ text: String) async throws {
        let before = try await backend.messages().filter { $0.role == "agent" }.count
        XCTAssertTrue(app.composer.waitForExistence(timeout: 20), "no chat input box")
        app.composer.tap()
        app.composer.typeText(text)
        XCTAssertTrue(app.waitFor(5) { app.sendButton.exists }, "no send button after typing")
        app.sendButton.tap()
        for _ in 0..<120 {
            let answers = try await backend.messages().filter { $0.role == "agent" }
            if answers.count > before, answers.last?.status == "committed", answers.last?.text.isEmpty == false {
                try await Task.sleep(for: .seconds(3))
                return
            }
            try await Task.sleep(for: .seconds(1))
        }
        XCTFail("no answer to \(text) within two minutes")
    }
}
