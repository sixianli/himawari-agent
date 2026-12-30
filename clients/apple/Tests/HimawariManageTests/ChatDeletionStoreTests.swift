import Foundation
import HimawariCore
import XCTest
@testable import HimawariManage

private actor DeletionServer: DeviceTransport {
    enum Reply {
        case ok(String)
        case refused(Int, String)
        case unreachable
        case cancelled
    }

    private(set) var sent: [[String: JSONValue]] = []
    private(set) var reasons: [String] = []
    private var replies: [String: [Reply]]

    init(_ replies: [String: [Reply]]) {
        self.replies = replies
    }

    nonisolated func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        if path == ManageGateway.challengePath {
            return DeviceResponse(status: 201, body: Data(#"{"challenge":"c","expiresAt":"2999-01-01T00:00:00.000Z"}"#.utf8))
        }
        let body = try JSONDecoder().decode([String: JSONValue].self, from: json)
        switch await reply(to: body, reason: confirm?.reason) {
        case .ok(let text): return DeviceResponse(status: 200, body: Data(text.utf8))
        case .refused(let status, let reason): return DeviceResponse(status: status, body: Data(#"{"error":{"code":"REFUSED","message":"no","retryable":false,"reasonCode":"\#(reason)"}}"#.utf8))
        case .unreachable: throw URLError(.cannotConnectToHost)
        case .cancelled: throw CancellationError()
        }
    }

    private func reply(to body: [String: JSONValue], reason: String?) -> Reply {
        sent.append(body)
        if let reason, !reason.isEmpty { reasons.append(reason) }
        guard case .string(let type)? = body["type"], let next = replies[type]?.first else { return .unreachable }
        if (replies[type]?.count ?? 0) > 1 { replies[type]?.removeFirst() }
        return next
    }

    func payloads(_ type: String) -> [[String: JSONValue]] {
        sent.compactMap { body in
            guard body["type"] == .string(type), case .object(let payload)? = body["payload"] else { return nil }
            return payload
        }
    }
}

private let previewed = #"{"payload":{"rounds":2,"running":false,"memories":[{"memoryId":"k1","text":"周五去大阪"}],"files":[{"name":"行程.pdf","kind":"document","sizeBytes":12}],"kept":[{"kind":"reminder","text":"交房租"}],"trashDays":7,"generatedAt":"2026-12-22T01:00:00.000Z"}}"#
private let recounted = previewed.replacingOccurrences(of: #""rounds":2"#, with: #""rounds":3"#)
private let mentioned = #"{"payload":{"mentions":[{"threadId":"t","messageIds":["m9"],"saidAt":"2026-12-21T03:00:00.000Z","quote":"大阪改成周六"},{"threadId":"other","messageIds":["x1"],"saidAt":"2026-12-21T04:00:00.000Z","quote":"酒店订好了"}],"generatedAt":"2026-12-22T01:00:00.000Z"}}"#
private let listed = #"{"payload":{"days":[{"date":"2026-12-22","rounds":4},{"date":"2026-12-21","rounds":9},{"date":"2026-11-30","rounds":2}],"timeZone":"Asia/Tokyo","generatedAt":"2026-12-22T01:00:00.000Z"}}"#
private let settled = #"{"resultRef":"chat-deletion:AAAAAAAAAAAAAAAAAAAAAA","replayed":false}"#

private func trash(_ ids: [String]) -> String {
    let rows = ids.map { #"{"deletionId":"\#($0)","threadId":"t","rounds":2,"memories":1,"files":0,"saidFrom":"2026-12-21T01:00:00.000Z","saidUntil":"2026-12-21T02:00:00.000Z","deletedAt":"2026-12-22T01:00:00.000Z","purgeAt":"2026-12-29T01:00:00.000Z"}"# }
    return #"{"payload":{"deletions":[\#(rows.joined(separator: ","))],"generatedAt":"2026-12-22T01:00:00.000Z"}}"#
}

@MainActor
final class ChatDeletionStoreTests: XCTestCase {
    private func client(_ server: DeletionServer) -> ChatDeletionClient {
        ChatDeletionClient(gateway: ManageGateway(transport: server, makeIdentifier: { UUID().uuidString }))
    }

    private func pick() throws -> ChatRoundPick {
        let messages = try ["m1", "m3"].enumerated().map { index, id in
            try JSONDecoder().decode(ThreadMessage.self, from: Data(#"{"messageId":"\#(id)","sequence":\#(index + 1),"role":"owner","runId":"run:\#(id)","contentRef":"c","status":"committed","committedAt":"2026-12-21T01:00:00Z"}"#.utf8))
        }
        return try XCTUnwrap(ChatRoundPick(id: "chat-deletion:AAAAAAAAAAAAAAAAAAAAAA", threadId: "t", rounds: ["run:m1", "run:m3"], messages: messages))
    }

    private func sheet(_ server: DeletionServer) throws -> ChatDeletionStore {
        ChatDeletionStore(pick: .rounds(try pick()), client: client(server), wait: {})
    }

    private func messageIds(_ payload: [String: JSONValue]) -> JSONValue? {
        guard case .object(let rounds)? = payload["rounds"] else { return nil }
        return rounds["messageIds"]
    }

    func testChosenDaysAreSentAsTheyWereListedAndATickedMentionGoesWithThem() async throws {
        let server = DeletionServer(["chat.deletion.days.read": [.ok(listed)], "chat.deletion.preview.read": [.ok(previewed)], "chat.deletion.mentions.read": [.ok(mentioned)], "chat.deletion.delete": [.ok(settled)]])
        let days = ChatDaysStore(client: client(server), wait: {})
        XCTAssertNil(days.pick)
        await days.load()
        XCTAssertEqual(days.months.map(\.id), ["2026-12", "2026-11"])
        XCTAssertNil(days.pick, "days were picked before the owner chose any")
        days.toggleAll()
        XCTAssertTrue(days.allPicked)
        XCTAssertEqual(days.pick?.rounds, 15)
        days.toggle(days.days[0])
        XCTAssertFalse(days.allPicked)
        let store = ChatDeletionStore(pick: .days(try XCTUnwrap(days.pick)), client: client(server), wait: {})
        XCTAssertEqual(store.rounds, 11)
        await store.load()
        await store.findMentions()
        guard case .found(let found) = store.mentions else { return XCTFail("no mentions: \(store.mentions)") }
        await store.toggle(found[0])
        _ = await store.delete(reason: "r")
        let sent = await server.payloads("chat.deletion.delete").compactMap { $0["rounds"] }
        XCTAssertEqual(sent, [.object([
            "threadId": .null,
            "messageIds": .array([.string("m9")]),
            "days": .object([
                "dates": .array([.string("2026-12-21"), .string("2026-11-30")]),
                "timeZone": .string("Asia/Tokyo"),
                "until": .string("2026-12-22T01:00:00.000Z"),
            ]),
        ])])
    }

    func testWhatHimawariFoundIsSentAsItWasOfferedAndTheSheetSaysHowMuch() async throws {
        let server = DeletionServer(["chat.deletion.preview.read": [.ok(previewed)], "chat.deletion.mentions.read": [.ok(mentioned)], "chat.deletion.delete": [.ok(settled)]])
        let offered = try JSONDecoder().decode(OfferedDeletion.self, from: Data(#"{"threadId":null,"messageIds":["m1"],"days":{"dates":["2026-12-21"],"timeZone":"Asia/Tokyo","until":"2026-12-22T01:00:00.000Z"}}"#.utf8))
        let answer = try JSONDecoder().decode(ThreadMessage.self, from: Data(#"{"messageId":"m8","sequence":8,"role":"agent","runId":"run:m8","contentRef":"c","status":"committed","committedAt":"2026-12-22T01:00:00Z"}"#.utf8))
        let store = ChatDeletionStore(pick: .offered(OfferedDeletionPick(offered: offered, under: answer)), client: client(server), wait: {})
        await store.load()
        XCTAssertEqual(store.rounds, 2)
        await store.findMentions()
        guard case .found(let found) = store.mentions else { return XCTFail("no mentions: \(store.mentions)") }
        await store.toggle(found[0])
        _ = await store.delete(reason: "r")
        let sent = await server.payloads("chat.deletion.delete").compactMap { $0["rounds"] }
        XCTAssertEqual(sent, [.object([
            "threadId": .null,
            "messageIds": .array([.string("m1"), .string("m9")]),
            "days": .object([
                "dates": .array([.string("2026-12-21")]),
                "timeZone": .string("Asia/Tokyo"),
                "until": .string("2026-12-22T01:00:00.000Z"),
            ]),
        ])])
    }

    func testDaysThatCannotBeReadAreNotShownAsNoChats() async throws {
        let server = DeletionServer(["chat.deletion.days.read": [.unreachable]])
        let days = ChatDaysStore(client: client(server), wait: { throw CancellationError() })
        await days.load()
        XCTAssertEqual(days.phase, .unreachable)
    }

    func testTheSheetForgetsMemoriesAndDeletesFilesUnlessToldNotTo() async throws {
        let server = DeletionServer(["chat.deletion.preview.read": [.ok(previewed)], "chat.deletion.delete": [.ok(settled)]])
        let store = try sheet(server)
        await store.load()
        guard case .ready(let preview) = store.phase else { return XCTFail("the sheet did not load: \(store.phase)") }
        XCTAssertEqual(preview.memories.map(\.text), ["周五去大阪"])
        XCTAssertEqual(store.rounds, 2)
        let deleted = await store.delete(reason: "删除这 2 轮聊天")
        XCTAssertEqual(deleted, 2)
        let sent = await server.payloads("chat.deletion.delete")
        XCTAssertEqual(sent, [[
            "deletionId": .string("chat-deletion:AAAAAAAAAAAAAAAAAAAAAA"),
            "rounds": .object(["threadId": .string("t"), "messageIds": .array([.string("m1"), .string("m3")]), "days": .null]),
            "forgetMemories": .bool(true),
            "deleteFiles": .bool(true),
        ]])
        let reasons = await server.reasons
        XCTAssertEqual(reasons, ["删除这 2 轮聊天"])
    }

    func testTurnedOffChoicesAreSentAsOff() async throws {
        let server = DeletionServer(["chat.deletion.preview.read": [.ok(previewed)], "chat.deletion.delete": [.ok(settled)]])
        let store = try sheet(server)
        await store.load()
        store.forgetsMemories = false
        store.deletesFiles = false
        _ = await store.delete(reason: "r")
        let sent = await server.payloads("chat.deletion.delete")
        XCTAssertEqual(sent.first?["forgetMemories"], .bool(false))
        XCTAssertEqual(sent.first?["deleteFiles"], .bool(false))
    }

    func testLaterMentionsAreOnlyDeletedOnceTicked() async throws {
        let server = DeletionServer(["chat.deletion.preview.read": [.ok(previewed), .ok(recounted)], "chat.deletion.mentions.read": [.ok(mentioned)], "chat.deletion.delete": [.ok(settled)]])
        let store = try sheet(server)
        await store.load()
        await store.findMentions()
        guard case .found(let found) = store.mentions else { return XCTFail("no mentions: \(store.mentions)") }
        XCTAssertEqual(found.map(\.quote), ["大阪改成周六", "酒店订好了"])
        XCTAssertTrue(store.picked.isEmpty, "a later mention was ticked without asking")
        await store.toggle(found[1])
        XCTAssertEqual(store.picked, ["x1"])
        XCTAssertEqual(store.rounds, 3)
        _ = await store.delete(reason: "r")
        let asked = await server.payloads("chat.deletion.preview.read").compactMap(messageIds)
        XCTAssertEqual(asked, [.array([.string("m1"), .string("m3")]), .array([.string("m1"), .string("m3"), .string("x1")])])
        let sent = await server.payloads("chat.deletion.delete").compactMap(messageIds)
        XCTAssertEqual(sent, [.array([.string("m1"), .string("m3"), .string("x1")])])
    }

    func testAMentionThatCannotBeCountedIsNotTicked() async throws {
        let server = DeletionServer(["chat.deletion.preview.read": [.ok(previewed), .unreachable, .ok(recounted), .ok(previewed)], "chat.deletion.mentions.read": [.ok(mentioned)]])
        let store = try sheet(server)
        await store.load()
        await store.findMentions()
        guard case .found(let found) = store.mentions else { return XCTFail("no mentions: \(store.mentions)") }
        await store.toggle(found[0])
        XCTAssertEqual(store.problem, .notCounted)
        XCTAssertTrue(store.picked.isEmpty)
        XCTAssertEqual(store.rounds, 2)
        await store.toggle(found[0])
        XCTAssertEqual(store.rounds, 3)
        XCTAssertNil(store.problem)
        await store.toggle(found[0])
        XCTAssertTrue(store.picked.isEmpty)
        XCTAssertEqual(store.rounds, 2)
    }

    func testNotBeingAbleToLookIsSaidAndDoesNotStopDeleting() async throws {
        let server = DeletionServer(["chat.deletion.preview.read": [.ok(previewed)], "chat.deletion.mentions.read": [.refused(500, "INTERNAL"), .ok(mentioned)], "chat.deletion.delete": [.ok(settled)]])
        let store = try sheet(server)
        await store.load()
        await store.findMentions()
        XCTAssertEqual(store.mentions, .unreachable)
        let deleted = await store.delete(reason: "r")
        XCTAssertNotNil(deleted)
        await store.findMentions()
        guard case .found = store.mentions else { return XCTFail("looking again found nothing: \(store.mentions)") }
    }

    func testNothingIsDeletedBeforeTheSheetHasLoaded() async throws {
        let server = DeletionServer(["chat.deletion.delete": [.ok(settled)]])
        let store = try sheet(server)
        let deleted = await store.delete(reason: "r")
        XCTAssertNil(deleted)
        let sent = await server.sent
        XCTAssertTrue(sent.isEmpty)
    }

    func testTheSheetKeepsTryingUntilTheServerAnswers() async throws {
        let server = DeletionServer(["chat.deletion.preview.read": [.unreachable, .unreachable, .ok(previewed)]])
        let store = try sheet(server)
        await store.load()
        guard case .ready = store.phase else { return XCTFail("the sheet gave up: \(store.phase)") }
        let asked = await server.payloads("chat.deletion.preview.read")
        XCTAssertEqual(asked.count, 3)
    }

    func testRoundsAlreadyDeletedElsewhereAreSaidToBeGone() async throws {
        let server = DeletionServer(["chat.deletion.preview.read": [.refused(404, "CHAT_DELETION_NOT_FOUND")]])
        let store = try sheet(server)
        await store.load()
        XCTAssertEqual(store.phase, .gone)
    }

    func testARoundThatHasNotStoppedSaysSoAndCanBeTriedAgain() async throws {
        let server = DeletionServer(["chat.deletion.preview.read": [.ok(previewed)], "chat.deletion.delete": [.refused(409, "CHAT_DELETION_ROUND_RUNNING"), .ok(settled)]])
        let store = try sheet(server)
        await store.load()
        let first = await store.delete(reason: "r")
        XCTAssertNil(first)
        XCTAssertEqual(store.problem, .stillRunning)
        let second = await store.delete(reason: "r")
        XCTAssertNotNil(second)
        XCTAssertNil(store.problem)
        let ids = await server.payloads("chat.deletion.delete").compactMap { $0["deletionId"] }
        XCTAssertEqual(Set(ids.map { "\($0)" }).count, 1)
    }

    func testAnyOtherRefusalSaysItWasNotDeleted() async throws {
        let server = DeletionServer(["chat.deletion.preview.read": [.ok(previewed)], "chat.deletion.delete": [.refused(500, "INTERNAL")]])
        let store = try sheet(server)
        await store.load()
        let deleted = await store.delete(reason: "r")
        XCTAssertNil(deleted)
        XCTAssertEqual(store.problem, .failed)
    }

    func testTheTrashListsWhatIsLeftAfterPuttingBackAndAfterDeletingForGood() async throws {
        let server = DeletionServer([
            "chat.deletion.trash.read": [.ok(trash(["one", "two", "three"])), .ok(trash(["two", "three"])), .ok(trash(["three"]))],
            "chat.deletion.restore": [.ok(settled)],
            "chat.deletion.purge": [.ok(settled)],
        ])
        let store = ChatTrashStore(client: client(server), wait: {})
        await store.load()
        XCTAssertEqual(store.deletions.map(\.deletionId), ["one", "two", "three"])
        let restored = await store.restore(store.deletions[0])
        XCTAssertTrue(restored)
        XCTAssertEqual(store.deletions.map(\.deletionId), ["two", "three"])
        let afterRestore = await server.reasons
        XCTAssertTrue(afterRestore.isEmpty, "putting back asked for Face ID")
        let purged = await store.purge(store.deletions[0], reason: "现在彻底删除")
        XCTAssertTrue(purged)
        XCTAssertEqual(store.deletions.map(\.deletionId), ["three"])
        let afterPurge = await server.reasons
        XCTAssertEqual(afterPurge, ["现在彻底删除"])
    }

    func testAnUnreachableTrashIsNotShownAsEmpty() async throws {
        let server = DeletionServer(["chat.deletion.trash.read": [.unreachable]])
        let store = ChatTrashStore(client: client(server), wait: { throw CancellationError() })
        await store.load()
        XCTAssertEqual(store.phase, .unreachable)
    }

    func testARefusedChangeSaysSoAndKeepsTheList() async throws {
        let server = DeletionServer(["chat.deletion.trash.read": [.ok(trash(["one"]))], "chat.deletion.restore": [.refused(500, "INTERNAL")]])
        let store = ChatTrashStore(client: client(server), wait: {})
        await store.load()
        let restored = await store.restore(store.deletions[0])
        XCTAssertFalse(restored)
        XCTAssertTrue(store.failed)
        XCTAssertEqual(store.deletions.count, 1)
    }

    func testTwoDeletionsFromTheSameDaySayWhenEachWasDeletedAndOthersDoNot() throws {
        func chat(_ id: String, rounds: Int, deletedAt: String) throws -> TrashedChat {
            try JSONDecoder().decode(TrashedChat.self, from: Data(#"{"deletionId":"\#(id)","threadId":"t","rounds":\#(rounds),"memories":0,"files":0,"saidFrom":"2026-12-21T01:00:00.000Z","saidUntil":"2026-12-21T02:00:00.000Z","deletedAt":"\#(deletedAt)","purgeAt":"2026-12-29T01:00:00.000Z"}"#.utf8))
        }
        let first = try chat("one", rounds: 1, deletedAt: "2026-12-22T01:10:00.000Z")
        let second = try chat("two", rounds: 1, deletedAt: "2026-12-22T01:45:00.000Z")
        let other = try chat("three", rounds: 4, deletedAt: "2026-12-22T01:45:00.000Z")
        let now = try XCTUnwrap(Timestamp.parse("2026-12-22T02:00:00.000Z"))
        let all = [first, second, other]
        XCTAssertNotEqual(first.detail(among: all, now: now), second.detail(among: all, now: now))
        XCTAssertEqual(other.detail(among: all, now: now), M.daysLeft(7))
        XCTAssertEqual(first.detail(among: [first, other], now: now), M.daysLeft(7))
    }

    func testDaysLeftNeverReadsZeroWhileItCanStillBePutBack() throws {
        let server = trash(["one"])
        struct Trash: Decodable { let deletions: [TrashedChat] }
        let chat = try JSONDecoder().decode(Snapshot<Trash>.self, from: Data(server.utf8)).payload.deletions[0]
        let deleted = try XCTUnwrap(Timestamp.parse(chat.deletedAt))
        XCTAssertEqual(chat.daysLeft(now: deleted), 7)
        XCTAssertEqual(chat.daysLeft(now: deleted.addingTimeInterval(86_400)), 6)
        XCTAssertEqual(chat.daysLeft(now: deleted.addingTimeInterval(7 * 86_400 - 60)), 1)
    }
}
