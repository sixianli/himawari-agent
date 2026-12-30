import Foundation
import HimawariCore
import XCTest
@testable import HimawariManage

private actor MacSourcesServer {
    private(set) var devices: [SharingMac]
    private(set) var any: Bool
    private(set) var reasons: [String] = []
    private var problem: Error?

    init(_ sources: [MacSources], any: Bool = true) {
        devices = sources.enumerated().map { SharingMac(deviceId: "dev_\($0.offset)", name: "Mac \($0.offset)", sources: $0.element) }
        self.any = any
    }

    func fail(with problem: Error?) { self.problem = problem }

    func read() throws -> MacSourcesSnapshot {
        if let problem { throw problem }
        return MacSourcesSnapshot(devices: devices, messagesKept: MacSourcesSnapshot.MessagesKept(days: 30, any: any))
    }

    func delete(_ reason: String) throws {
        if let problem { throw problem }
        reasons.append(reason)
        any = false
    }
}

@MainActor
final class MacSourcesStoreTests: XCTestCase {
    private func store(_ server: MacSourcesServer) -> MacSourcesStore {
        MacSourcesStore(read: { try await server.read() }, deleteKept: { try await server.delete($0) })
    }

    func testMessagesReadAsOnWhenAnyMacReadsThemAndAsOneStepLeftOnlyWhenNoneDoes() async {
        let cases: [([MacSources.Messages], MacSources.Messages)] = [
            ([.off, .on], .on), ([.notAllowed, .on], .on), ([.off, .notAllowed], .notAllowed), ([.off], .off), ([], .off),
        ]
        for (states, expected) in cases {
            let shown = store(MacSourcesServer(states.map { MacSources(messages: $0, folders: []) }))
            await shown.load()
            XCTAssertEqual(shown.messages, expected, "\(states)")
        }
    }

    func testDeletingTheServerCopyLeavesTheMacListedAndSaysNothingIsKept() async {
        let server = MacSourcesServer([MacSources(messages: .on, folders: [MacSources.Folder(name: "工作", canChange: false)])])
        let shown = store(server)
        await shown.load()
        XCTAssertTrue(shown.keepsMessages)
        await shown.deleteMessages(reason: "删掉")
        XCTAssertFalse(shown.keepsMessages)
        XCTAssertEqual(shown.macs.count, 1)
        XCTAssertEqual(shown.folderCount, 1)
        let reasons = await server.reasons
        XCTAssertEqual(reasons, ["删掉"])
    }

    func testCancellingTheConfirmationKeepsTheCopyAndShowsNoProblemButAFailureIsSaid() async {
        let server = MacSourcesServer([MacSources(messages: .on, folders: [])])
        let shown = store(server)
        await shown.load()
        await server.fail(with: SensesGatewayError.confirmationCancelled)
        await shown.deleteMessages(reason: "删掉")
        XCTAssertNil(shown.problem)
        await server.fail(with: URLError(.notConnectedToInternet))
        await shown.deleteMessages(reason: "删掉")
        XCTAssertEqual(shown.problem, .notDeleted)
        XCTAssertTrue(shown.keepsMessages)
        await shown.load()
        XCTAssertEqual(shown.problem, .unread)
        XCTAssertEqual(shown.macs.count, 1)
    }
}
