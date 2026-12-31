import Foundation
import HimawariCore
import XCTest
@testable import HimawariManage

private final class ScriptedCloser: AccountCloser, @unchecked Sendable {
    private let lock = NSLock()
    private var dates: [Result<String, Error>]
    private let closing: Result<String, Error>
    private(set) var reasons: [String] = []

    init(dates: [Result<String, Error>], closing: Result<String, Error> = .failure(URLError(.cannotConnectToHost))) {
        self.dates = dates
        self.closing = closing
    }

    func eraseAt() async throws -> String {
        try lock.withLock { dates.count > 1 ? dates.removeFirst() : dates[0] }.get()
    }

    func close(reason: String) async throws -> String {
        lock.withLock { reasons.append(reason) }
        return try closing.get()
    }
}

private struct OwnerCancelled: Error {}

private let eraseAt = "2026-12-29T06:40:00.000Z"

@MainActor
final class AccountDeletionStoreTests: XCTestCase {
    func testThePageShowsTheServersDateAndNeverCountsTheDaysItself() async {
        let store = AccountDeletionStore(closer: ScriptedCloser(dates: [.success(eraseAt)]))
        XCTAssertEqual(store.phase, .loading)
        await store.load()
        XCTAssertEqual(store.phase, .ready(eraseAt: Timestamp.parse(eraseAt)!))
    }

    func testAnUnreadableDateShowsNoDeletionAndRecoversByItself() async {
        let closer = ScriptedCloser(dates: [.failure(URLError(.notConnectedToInternet)), .success("soon"), .success(eraseAt)])
        let store = AccountDeletionStore(closer: closer, wait: {})
        await store.reload()
        XCTAssertEqual(store.phase, .unreachable)
        await store.load()
        XCTAssertEqual(store.phase, .ready(eraseAt: Timestamp.parse(eraseAt)!))
    }

    func testAPageClosedWhileUnreachableStopsAsking() async {
        let store = AccountDeletionStore(closer: ScriptedCloser(dates: [.failure(URLError(.notConnectedToInternet))]), wait: { throw CancellationError() })
        await store.load()
        XCTAssertEqual(store.phase, .unreachable)
    }

    func testClosingHandsBackTheDateTheServerSettledOn() async {
        let closer = ScriptedCloser(dates: [.success(eraseAt)], closing: .success(eraseAt))
        let store = AccountDeletionStore(closer: closer)
        let closed = await store.close(reason: "r")
        XCTAssertEqual(closed, eraseAt)
        XCTAssertEqual(closer.reasons, ["r"])
        XCTAssertFalse(store.failed)
        XCTAssertFalse(store.working)
    }

    func testAServerFailureIsToldAndTheAccountStaysOpen() async {
        let store = AccountDeletionStore(closer: ScriptedCloser(dates: [.success(eraseAt)], closing: .failure(DeviceAPIError.server(status: 503, code: nil))))
        let closed = await store.close(reason: "r")
        XCTAssertNil(closed)
        XCTAssertTrue(store.failed)
    }

    func testCancellingFaceIDSaysNothing() async {
        let store = AccountDeletionStore(closer: ScriptedCloser(dates: [.success(eraseAt)], closing: .failure(OwnerCancelled())))
        let closed = await store.close(reason: "r")
        XCTAssertNil(closed)
        XCTAssertFalse(store.failed)
    }
}
