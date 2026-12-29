import Foundation
import HimawariCore
import XCTest
@testable import HimawariManage

private actor StopServer: DeviceTransport {
    private(set) var sent: [(path: String, body: [String: JSONValue])] = []

    nonisolated func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        let body = try JSONDecoder().decode([String: JSONValue].self, from: json)
        await record(path, body)
        if path == ManageGateway.textPath {
            return DeviceResponse(status: 200, body: Data(#"{"payloadRef":"ref-stop"}"#.utf8))
        }
        return DeviceResponse(status: 200, body: Data("{}".utf8))
    }

    private func record(_ path: String, _ body: [String: JSONValue]) {
        sent.append((path, body))
    }
}

final class ThreadRunStopperTests: XCTestCase {
    func testStoppingCancelsTheWorkingRunAtTheRevisionItSaw() async throws {
        let server = StopServer()
        let stopper = ThreadRunStopper(gateway: ManageGateway(transport: server, makeIdentifier: { "0123456789abcdef0123" }))
        let run = try JSONDecoder().decode(ThreadRunSummary.self, from: Data(#"{"runId":"run-1","revision":3,"status":"running"}"#.utf8))
        try await stopper.stop(threadId: "thread-1", run: run)
        let sent = await server.sent
        XCTAssertEqual(sent.first?.path, ManageGateway.textPath)
        let command = sent.last?.body
        XCTAssertEqual(command?["type"], .string("thread.run.cancel"))
        XCTAssertEqual(command?["payload"], .object([
            "threadId": .string("thread-1"),
            "runId": .string("run-1"),
            "expectedRunRevision": .number(3),
            "resultRef": .string("ref-stop"),
        ]))
    }

    func testTryingAgainNamesTheRoundThatWentWrongAndTwoTapsAskForTheSameThing() async throws {
        let server = StopServer()
        let retrier = ThreadRoundRetrier(gateway: ManageGateway(transport: server, makeIdentifier: { "0123456789abcdef0123" }))
        try await retrier.tryAgain(threadId: "thread-1", runId: "run-1")
        try await retrier.tryAgain(threadId: "thread-1", runId: "run-1")
        let commands = await server.sent.filter { $0.path != ManageGateway.textPath }.map(\.body)
        XCTAssertEqual(commands.map { $0["type"] }, [.string("thread.run.retry"), .string("thread.run.retry")])
        XCTAssertEqual(commands.first?["payload"], .object([
            "threadId": .string("thread-1"),
            "runId": .string("run-1"),
            "resultRef": .string("ref-stop"),
        ]))
        XCTAssertNotNil(commands.first?["idempotencyKey"])
        XCTAssertEqual(commands.first?["idempotencyKey"], commands.last?["idempotencyKey"])
    }

    func testCorrectingWhereWordsWentNamesTheJobOrNoneAndTwoCorrectionsAreTwoAsks() async throws {
        let server = StopServer()
        let ids = Counter()
        let placer = ThreadWordsPlacer(gateway: ManageGateway(transport: server, makeIdentifier: { ids.next() }))
        try await placer.place(threadId: "thread-1", messageId: "message-2", jobRunId: nil)
        try await placer.place(threadId: "thread-1", messageId: "message-2", jobRunId: "run-1")
        let commands = await server.sent.filter { $0.path != ManageGateway.textPath }.map(\.body)
        XCTAssertEqual(commands.map { $0["type"] }, [.string("thread.words.place"), .string("thread.words.place")])
        XCTAssertEqual(commands.map { $0["payload"] }, [JSONValue.null, .string("run-1")].map { job in
            .object(["threadId": .string("thread-1"), "messageId": .string("message-2"), "jobRunId": job, "resultRef": .string("ref-stop")])
        })
        XCTAssertNotEqual(commands.first?["idempotencyKey"], commands.last?["idempotencyKey"])
    }
}

private final class Counter: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0

    func next() -> String {
        lock.withLock {
            count += 1
            return "0123456789abcdef01\(count + 10)"
        }
    }
}
