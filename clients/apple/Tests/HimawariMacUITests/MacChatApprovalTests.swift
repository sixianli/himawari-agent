#if os(macOS)
import AppKit
import HimawariChat
import HimawariCore
import HimawariDesign
@testable import HimawariMacUI
@testable import HimawariManage
import HimawariShell
import SwiftUI
import Testing

private final class AnswerRecordingServer: HTTPExchange, @unchecked Sendable {
    private struct Envelope: Decodable {
        struct Payload: Decodable {
            let approvalRequestId: String?
            let decision: String?
        }

        let type: String
        let payload: Payload
    }

    private let lock = NSLock()
    private var bodies: [Data] = []

    var answers: [String] {
        lock.withLock { bodies }
            .compactMap { try? JSONDecoder().decode(Envelope.self, from: $0) }
            .filter { $0.type == "approval.respond" }
            .map { "\($0.payload.approvalRequestId ?? "-") \($0.payload.decision ?? "-")" }
    }

    func send(_ request: URLRequest) async throws -> HTTPExchangeResponse {
        lock.withLock { bodies.append(request.httpBody ?? Data()) }
        if request.url?.path.hasSuffix("/approvals/challenge") == true {
            return HTTPExchangeResponse(status: 201, body: Data(#"{"challenge":"\#(String(repeating: "A", count: 48))"}"#.utf8))
        }
        return HTTPExchangeResponse(status: 500, body: Data("{}".utf8))
    }

    func stream(_ request: URLRequest) async throws -> (status: Int, chunks: AsyncThrowingStream<String, Error>) {
        throw HTTPExchangeError.streamingUnsupported
    }
}

@MainActor
@Suite(.serialized, .timeLimit(.minutes(2))) struct MacChatApprovalTests {
    private static let runId = DemoChatFixtures.opensSiteRunId
    private static let redInkOfAFewWords = 40
    private static let confirm: [CGFloat] = [0.06, 0.1]

    private func mac(waiting: Bool) throws -> (MacMainModel, AnswerRecordingServer) {
        let server = AnswerRecordingServer()
        let http = DeviceHTTPClient(exchange: server)
        let key = try SoftwareKeySigner()
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test")), deviceId: "dev_AAAAAAAAAAAAAAAAAAAAAA", deviceKey: key))
        let api = DeviceAPI(http: http)
        let main = try MacDemo.signedInMac(chat: .demo(DemoChatFixtures.opensSite(waiting: waiting))) { _, store in
            let actions = DeviceActionsModel(
                api: api,
                executor: DeviceActionExecutor(transport: api, journal: DeviceActionJournal(store: store), handlers: []),
                confirm: key,
                store: store
            )
            actions.pending = waiting ? DeviceActionsDemo.opensSite(runId: Self.runId) : []
            return actions
        }
        return (main, server)
    }

    @Test func aStepWaitingForTheOwnerCanBeApprovedRightInTheMacChat() async throws {
        let (main, server) = try mac(waiting: true)
        let screen = MacScreen(MacDemo.mainWindow(main))
        defer { screen.close() }
        let answered = try await screen.keepClicking(at: MacScreen.chatColumns(Self.confirm), keepingSheets: false) { !server.answers.isEmpty }
        if !answered { screen.describe() }
        #expect(answered, "nowhere in the Mac chat can the waiting step be approved")
        #expect(server.answers.first == "apr_demo_opens_site approved")
        #expect(main.selection == .chat)
    }

    @Test func anAnswerThatDidNotGetThroughSaysSoInTheMacChatAndTheWindowStays() async throws {
        let (main, server) = try mac(waiting: true)
        let screen = MacScreen(MacDemo.mainWindow(main))
        defer { screen.close() }
        try await Task.sleep(for: .seconds(2))
        AppKitException.tell("the card has been on screen for 2 seconds")
        let before = try screen.redInk()
        let actions = try #require(main.app.actions)
        let waiting = try #require(actions.pending.first)
        let answered = await actions.respond(waiting, approved: true)
        AppKitException.tell("the answer did not get through, the card now has to say so")
        try await Task.sleep(for: .seconds(2))
        let after = try screen.redInk()
        AppKitException.tell("red ink before=\(before) after=\(after)")
        if after <= before + Self.redInkOfAFewWords { screen.describe() }
        #expect(!answered)
        #expect(server.answers == ["apr_demo_opens_site approved"])
        #expect(actions.notices[waiting.id]?.text == DeviceActionsText.refused)
        #expect(after > before + Self.redInkOfAFewWords, "the Mac chat does not say the answer never got through")
        #expect(screen.window.isVisible)
    }

    @Test func aMacChatWithNothingWaitingHasNothingToApprove() async throws {
        let (main, server) = try mac(waiting: false)
        let screen = MacScreen(MacDemo.mainWindow(main))
        defer { screen.close() }
        try await Task.sleep(for: .seconds(2))
        _ = try await screen.clickUpwards(at: MacScreen.chatColumns(Self.confirm), keepingSheets: false) { false }
        #expect(server.answers.isEmpty)
        #expect(main.selection == .chat)
    }

    @Test func aChatPutTogetherByHandLeavesTheOwnerWithNothingToApprove() async throws {
        let (_, server) = try mac(waiting: true)
        let width = DesignTokens.Mac.windowMinWidth
        let screen = MacScreen(
            ChatView(store: .demo(DemoChatFixtures.opensSite(waiting: true)), threadId: DemoChatFixtures.osakaThreadId)
                .frame(width: width, height: DesignTokens.Mac.windowMinHeight)
        )
        defer { screen.close() }
        try await Task.sleep(for: .seconds(2))
        _ = try await screen.clickUpwards(at: MacScreen.chatColumns(Self.confirm, from: 0, width: width), keepingSheets: false) { false }
        #expect(server.answers.isEmpty)
    }
}
#endif
