import Foundation
import HimawariCore
@testable import HimawariManage
import XCTest

@MainActor
final class ProjectsStoreTests: XCTestCase {
    private actor Server: DeviceTransport {
        private(set) var asked: [String] = []

        func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
            guard path != ManageGateway.challengePath else {
                return DeviceResponse(status: 200, body: Data(#"{"challenge":"nonce-1"}"#.utf8))
            }
            let body = try JSONDecoder().decode([String: JSONValue].self, from: json)
            guard case .string(let type) = body["type"] else { return DeviceResponse(status: 400, body: Data()) }
            asked.append(type)
            let project = #""projectId":"project:01","name":"记账网页","state":"done","updatedAt":"2026-12-22T05:20:00.000Z""#
            let payload = type == "projects.list.read"
                ? #"{"projects":[{\#(project)}],"generatedAt":"2026-12-22T05:21:00.000Z"}"#
                : #"{\#(project),"threadId":null,"program":null,"requirements":[],"lines":[],"opens":null,"versions":[],"spentMicros":0,"orderSpentMicros":0,"budgetMicros":null}"#
            return DeviceResponse(status: 200, body: Data(#"{"payload":\#(payload)}"#.utf8))
        }
    }

    private struct NoNetwork: HTTPExchange {
        func send(_ request: URLRequest) async throws -> HTTPExchangeResponse { throw URLError(.notConnectedToInternet) }
        func stream(_ request: URLRequest) async throws -> (status: Int, chunks: AsyncThrowingStream<String, Error>) { throw HTTPExchangeError.streamingUnsupported }
    }

    func testAProjectMadeInTheChatJoinsTheListAsSoonAsItsPageIsRead() async throws {
        let server = Server()
        let store = ProjectsStore(gateway: ManageGateway(transport: server), api: DeviceAPI(http: DeviceHTTPClient(exchange: NoNetwork())))
        XCTAssertTrue(store.projects.isEmpty)
        _ = try await store.page("project:01")
        XCTAssertEqual(store.projects.map(\.projectId), ["project:01"])
        _ = try await store.page("project:01")
        let asked = await server.asked
        XCTAssertEqual(asked, ["projects.page.read", "projects.list.read", "projects.page.read"])
    }
}
