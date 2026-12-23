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
@Suite(.serialized) struct MacChatApprovalTests {
    private static let runId = DemoChatFixtures.opensSiteRunId
    private static let confirm: [CGFloat] = [0.75, 0.62]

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

    @Test func aCopyOnTheMacReachesTheSystemPasteboard() {
        SystemCopy.write("before")
        SystemCopy.write("let answer = 42")
        #expect(NSPasteboard.general.string(forType: .string) == "let answer = 42")
    }
}
#endif
