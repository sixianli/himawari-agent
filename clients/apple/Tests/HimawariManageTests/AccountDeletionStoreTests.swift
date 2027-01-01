import Foundation
import HimawariCore
import XCTest
@testable import HimawariManage

private final class ScriptedCloser: AccountCloser, @unchecked Sendable {
    private let lock = NSLock()
    private var plans: [Result<AccountErasePlan, Error>]
    private let closing: Result<String, Error>
    private(set) var reasons: [String] = []

    init(plans: [Result<AccountErasePlan, Error>], closing: Result<String, Error> = .failure(URLError(.cannotConnectToHost))) {
        self.plans = plans
        self.closing = closing
    }

    func plan() async throws -> AccountErasePlan {
        try lock.withLock { plans.count > 1 ? plans.removeFirst() : plans[0] }.get()
    }

    func close(reason: String) async throws -> String {
        lock.withLock { reasons.append(reason) }
        return try closing.get()
    }
}

private struct OwnerCancelled: Error {}

private let eraseAt = "2026-12-29T06:40:00.000Z"
private let goneAt = "2027-01-28T06:40:00.000Z"
private let planned = AccountErasePlan(eraseAt: eraseAt, lockedBackupsGoneAt: goneAt)

@MainActor
final class AccountDeletionStoreTests: XCTestCase {
    func testThePageShowsTheServersDateAndNeverCountsTheDaysItself() async {
        let store = AccountDeletionStore(closer: ScriptedCloser(plans: [.success(planned)]))
        XCTAssertEqual(store.phase, .loading)
        await store.load()
        XCTAssertEqual(store.phase, .ready(.init(eraseAt: Timestamp.parse(eraseAt)!, lockedBackupsGoneAt: Timestamp.parse(goneAt)!)))
    }

    func testWithoutLockedBackupsThereIsNoDateForThem() async {
        let store = AccountDeletionStore(closer: ScriptedCloser(plans: [.success(AccountErasePlan(eraseAt: eraseAt, lockedBackupsGoneAt: nil))]))
        await store.load()
        XCTAssertEqual(store.phase, .ready(.init(eraseAt: Timestamp.parse(eraseAt)!, lockedBackupsGoneAt: nil)))
    }

    func testAnUnreadableDateShowsNoDeletionAndRecoversByItself() async {
        let closer = ScriptedCloser(plans: [.failure(URLError(.notConnectedToInternet)), .success(AccountErasePlan(eraseAt: "soon", lockedBackupsGoneAt: nil)), .success(AccountErasePlan(eraseAt: eraseAt, lockedBackupsGoneAt: "later")), .success(planned)])
        let store = AccountDeletionStore(closer: closer, wait: {})
        await store.reload()
        XCTAssertEqual(store.phase, .unreachable)
        await store.load()
        XCTAssertEqual(store.phase, .ready(.init(eraseAt: Timestamp.parse(eraseAt)!, lockedBackupsGoneAt: Timestamp.parse(goneAt)!)))
    }

    func testAPageClosedWhileUnreachableStopsAsking() async {
        let store = AccountDeletionStore(closer: ScriptedCloser(plans: [.failure(URLError(.notConnectedToInternet))]), wait: { throw CancellationError() })
        await store.load()
        XCTAssertEqual(store.phase, .unreachable)
    }

    func testClosingHandsBackTheDateTheServerSettledOn() async {
        let closer = ScriptedCloser(plans: [.success(planned)], closing: .success(eraseAt))
        let store = AccountDeletionStore(closer: closer)
        let closed = await store.close(reason: "r")
        XCTAssertEqual(closed, eraseAt)
        XCTAssertEqual(closer.reasons, ["r"])
        XCTAssertFalse(store.failed)
        XCTAssertFalse(store.working)
    }

    func testAServerFailureIsToldAndTheAccountStaysOpen() async {
        let store = AccountDeletionStore(closer: ScriptedCloser(plans: [.success(planned)], closing: .failure(DeviceAPIError.server(status: 503, code: nil))))
        let closed = await store.close(reason: "r")
        XCTAssertNil(closed)
        XCTAssertTrue(store.failed)
    }

    func testCancellingFaceIDSaysNothing() async {
        let store = AccountDeletionStore(closer: ScriptedCloser(plans: [.success(planned)], closing: .failure(OwnerCancelled())))
        let closed = await store.close(reason: "r")
        XCTAssertNil(closed)
        XCTAssertFalse(store.failed)
    }
}
