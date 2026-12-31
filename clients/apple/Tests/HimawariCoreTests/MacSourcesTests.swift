import Foundation
import XCTest
@testable import HimawariCore

private actor RecordingMacSources: MacSourcesTransport {
    private(set) var sent: [MacSources] = []
    private var failures: Int
    private var duringFirst: (@Sendable () async -> Void)?

    init(failures: Int = 0, duringFirst: (@Sendable () async -> Void)? = nil) {
        self.failures = failures
        self.duringFirst = duringFirst
    }

    func during(_ work: @escaping @Sendable () async -> Void) { duringFirst = work }

    func macSources() async throws -> MacSourcesSnapshot { throw DeviceAPIError.invalidResponse }

    func reportMacSources(_ sources: MacSources) async throws {
        if failures > 0 {
            failures -= 1
            throw DeviceAPIError.invalidResponse
        }
        sent.append(sources)
        let work = duringFirst
        duringFirst = nil
        await work?()
    }
}

final class MacSourcesTests: XCTestCase {
    private let off = MacSources(messages: .off, folders: [])
    private let on = MacSources(messages: .on, folders: [MacSources.Folder(name: "工作", canChange: false)])

    func testTheReportIsWrittenTheWayTheServerReadsIt() throws {
        let sources = MacSources(messages: .notAllowed, folders: [MacSources.Folder(name: "下载", canChange: true)])
        let written = try XCTUnwrap(try JSONSerialization.jsonObject(with: JSONEncoder().encode(sources)) as? [String: Any])
        XCTAssertEqual(Set(written.keys), ["messages", "folders"])
        XCTAssertEqual(written["messages"] as? String, "not_allowed")
        let folder = try XCTUnwrap((written["folders"] as? [[String: Any]])?.first)
        XCTAssertEqual(Set(folder.keys), ["name", "canChange"])
    }

    func testThePhoneReadsWhatTheServerSends() throws {
        let body = #"{"devices":[{"deviceId":"dev_mac","name":"MacBook Air","sources":{"messages":"on","folders":[{"name":"工作","canChange":false}]}}],"messagesKept":{"days":30,"any":true}}"#
        let read = try JSONDecoder().decode(MacSourcesSnapshot.self, from: Data(body.utf8))
        XCTAssertEqual(read, MacSourcesSnapshot(
            devices: [SharingMac(deviceId: "dev_mac", name: "MacBook Air", sources: on)],
            messagesKept: MacSourcesSnapshot.MessagesKept(days: 30, any: true)
        ))
    }

    func testTheSameStateIsReportedOnceAndAChangeIsReportedAgain() async {
        let server = RecordingMacSources()
        let reporter = MacSourcesReporter(transport: server)
        for state in [off, off, on, on, off] { await reporter.report(state) }
        let sent = await server.sent
        XCTAssertEqual(sent, [off, on, off])
    }

    func testAReportThatDidNotArriveIsSentTheNextTime() async {
        let server = RecordingMacSources(failures: 1)
        let reporter = MacSourcesReporter(transport: server)
        await reporter.report(on)
        await reporter.report(on)
        let sent = await server.sent
        XCTAssertEqual(sent, [on])
    }

    func testAChangeMadeWhileReportingIsNotLost() async {
        let server = RecordingMacSources()
        let reporter = MacSourcesReporter(transport: server)
        await server.during { [on] in await reporter.report(on) }
        await reporter.report(off)
        let sent = await server.sent
        XCTAssertEqual(sent, [off, on])
    }
}
