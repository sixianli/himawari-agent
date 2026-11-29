import Foundation
import HimawariCore
import XCTest
@testable import HimawariManage

private struct Failure: Error {}

@MainActor
final class PasskeyStoreTests: XCTestCase {
    nonisolated private static let missing = PasskeyStatus(created: false, createdAt: nil)
    nonisolated private static let created = PasskeyStatus(created: true, createdAt: "2026-11-29T00:00:00.000Z")

    func testOffersCreationOnlyWhenTheAccountHasNoPasskey() async {
        let store = PasskeyStore(status: { Self.missing }, create: { Self.created })
        XCTAssertEqual(store.state, .unknown)
        await store.load()
        XCTAssertEqual(store.state, .missing)
        await store.createPasskey()
        XCTAssertEqual(store.state, .created)
        XCTAssertFalse(store.failed)
    }

    func testShowsCreatedWhenThePasskeyAlreadyExistsAndNeverCreatesAgain() async {
        let store = PasskeyStore(status: { Self.created }, create: { throw Failure() })
        await store.load()
        XCTAssertEqual(store.state, .created)
        await store.createPasskey()
        XCTAssertEqual(store.state, .created)
        XCTAssertFalse(store.failed)
    }

    func testShowsNothingWhenTheStatusCannotBeRead() async {
        let store = PasskeyStore(status: { throw Failure() }, create: { Self.created })
        await store.load()
        XCTAssertEqual(store.state, .unknown)
        await store.createPasskey()
        XCTAssertEqual(store.state, .unknown)
    }

    func testCancellingKeepsTheButtonWithoutAnError() async {
        let store = PasskeyStore(status: { Self.missing }, create: { throw SignInFlowError.passkeyNotCreated })
        await store.load()
        await store.createPasskey()
        XCTAssertEqual(store.state, .missing)
        XCTAssertFalse(store.failed)
    }

    func testAServerRefusalKeepsTheButtonAndSaysItFailed() async {
        let store = PasskeyStore(status: { Self.missing }, create: { throw Failure() })
        await store.load()
        await store.createPasskey()
        XCTAssertEqual(store.state, .missing)
        XCTAssertTrue(store.failed)
        store.dismissFailure()
        XCTAssertFalse(store.failed)
    }
}
