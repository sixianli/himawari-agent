import Foundation
import HimawariCore
import XCTest
@testable import HimawariManage

private actor SoulServer: DeviceTransport {
    private(set) var sent: [[String: JSONValue]] = []
    private var version = 3
    private let answers: Int

    init(answers: Int = 200) {
        self.answers = answers
    }

    nonisolated func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        if path == ManageGateway.challengePath {
            return DeviceResponse(status: 201, body: Data(#"{"challenge":"c","expiresAt":"2026-12-28T00:00:30.000Z"}"#.utf8))
        }
        return await answer(try JSONDecoder().decode([String: JSONValue].self, from: json))
    }

    private func answer(_ body: [String: JSONValue]) -> DeviceResponse {
        sent.append(body)
        let item = #""source":"chat","restoredFrom":null,"createdAt":"2026-12-28T00:31:00.000Z","current":true"#
        switch body["type"] {
        case .string("soul.read") where answers == 501:
            return DeviceResponse(status: 501, body: Data("{}".utf8))
        case .string("soul.read"):
            let proposal = #"{"approvalId":"apr-1","kind":"noticed","changes":[{"before":"旧","after":"新","below":null}],"quotes":[],"rules":[],"expiresAt":"2027-01-11T00:31:00.000Z"}"#
            return DeviceResponse(status: 200, body: Data(#"{"payload":{"version":\#(version),"text":"说话\n先给结论。","maximumCharacters":1500,"versions":[{"version":\#(version),\#(item)}],"proposal":\#(proposal),"generatedAt":"2026-12-28T00:31:00.000Z"}}"#.utf8))
        case .string("soul.version.read"):
            return DeviceResponse(status: 200, body: Data(#"{"payload":{"version":2,\#(item),"text":"说话\n旧","changes":[{"before":"旧","after":null,"below":null}],"quotes":[{"text":"以后只说结论","saidAt":null}],"generatedAt":"2026-12-28T00:31:00.000Z"}}"#.utf8))
        default:
            version += 1
            return DeviceResponse(status: answers, body: Data("{}".utf8))
        }
    }

    var changes: [JSONValue] {
        sent.filter { $0["type"] == .string("soul.change") }.compactMap { $0["payload"] }
    }
}

@MainActor
final class SoulStoreTests: XCTestCase {
    func testSavingSendsTheWholeTextOverTheVersionThatWasReadThenReadsAgain() async {
        let server = SoulServer()
        let store = SoulStore(gateway: ManageGateway(transport: server))
        await store.load()
        XCTAssertEqual(store.soul?.proposal?.approvalId, "apr-1")
        store.draft = "只说结论。"
        let outcome = await store.save("只说结论。")
        XCTAssertEqual(outcome, .saved)
        XCTAssertNil(store.draft)
        XCTAssertEqual(store.soul?.version, 4)
        let changes = await server.changes
        XCTAssertEqual(changes, [.object(["action": .string("edit"), "expectedVersion": .number(3), "text": .string("只说结论。"), "version": .null])])
    }

    func testGoingBackSendsTheVersionToReturnTo() async throws {
        let server = SoulServer()
        let store = SoulStore(gateway: ManageGateway(transport: server))
        await store.load()
        let detail = try await store.version(2)
        XCTAssertEqual(detail.quotes.map(\.text), ["以后只说结论"])
        let outcome = await store.restore(2)
        XCTAssertEqual(outcome, .saved)
        let changes = await server.changes
        XCTAssertEqual(changes, [.object(["action": .string("restore"), "expectedVersion": .number(3), "text": .null, "version": .number(2)])])
    }

    func testAChangeMadeElsewhereKeepsWhatWasWrittenAndReadsTheNewText() async {
        let store = SoulStore(gateway: ManageGateway(transport: SoulServer(answers: 409)))
        await store.load()
        store.draft = "我写的"
        let outcome = await store.save("我写的")
        XCTAssertEqual(outcome, .changedElsewhere)
        XCTAssertEqual(store.draft, "我写的")
        XCTAssertEqual(store.soul?.version, 4)
    }

    func testAFailedSaveKeepsWhatWasWritten() async {
        let store = SoulStore(gateway: ManageGateway(transport: SoulServer(answers: 500)))
        await store.load()
        store.draft = "我写的"
        let outcome = await store.save("我写的")
        XCTAssertEqual(outcome, .failed)
        XCTAssertEqual(store.draft, "我写的")
    }

    func testAServerWithoutASoulHidesThePage() async {
        let store = SoulStore(gateway: ManageGateway(transport: SoulServer(answers: 501)))
        await store.load()
        XCTAssertEqual(store.phase, .unsupported)
        XCTAssertNil(store.soul)
    }

    func testUndoInTheChatGoesBackToTheVersionBeforeTheOneItMade() async throws {
        let server = SoulServer()
        try await SoulUndoer(gateway: ManageGateway(transport: server)).undo(SoulNotice(version: 5, current: true, changes: []))
        let changes = await server.changes
        XCTAssertEqual(changes, [.object(["action": .string("restore"), "expectedVersion": .number(5), "text": .null, "version": .number(4)])])
    }
}
