import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import HimawariCore

@Suite struct OutsideServiceTests {
    private func api(_ exchange: RecordingExchange) throws -> DeviceAPI {
        let http = DeviceHTTPClient(exchange: exchange, now: { Date(timeIntervalSince1970: 1_800_000_000) })
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test/")), deviceId: "dev_AAAAAAAAAAAAAAAAAAAAAA", deviceKey: try SoftwareKeySigner()))
        return DeviceAPI(http: http)
    }

    @Test(arguments: [
        (OutsideService.chatApp("line"), ["kind": "chat_app", "name": "line"]),
        (.app("google_drive"), ["kind": "app", "name": "google_drive"]),
        (.site("www.jal.co.jp"), ["kind": "site", "host": "www.jal.co.jp"]),
    ])
    func everyKindOfServiceIsAskedForByItsOwnName(service: OutsideService, asked: [String: String]) async throws {
        let exchange = RecordingExchange([HTTPExchangeResponse(status: 200, body: Data(#"{"logo":{"light":"l","dark":null},"pending":false}"#.utf8))])
        let answer = try await api(exchange).serviceLogo(service)
        #expect(answer == ServiceLogoAnswer(logo: ServicePicture(light: "l", dark: nil), pending: false))
        let request = try #require(exchange.requests.first)
        #expect(request.url?.path().hasSuffix("/services/logo") == true)
        #expect(try JSONDecoder().decode([String: String].self, from: try #require(request.httpBody)) == asked)
    }

    @Test func aSharedLinkIsKnownByItsHost() {
        #expect(OutsideService.site(of: "https://X.com/andy/status/1") == .site("x.com"))
        #expect(OutsideService.site(of: "不是网址") == nil)
    }

    @Test func onlyAStepThatUsesAConnectedAppNamesAnApp() {
        func step(_ tool: String, _ input: String?) -> ProcessStep {
            ProcessStep(id: "s", title: "t", icon: .world, phase: .completed, startedAt: .distantPast, endedAt: .distantPast, input: input, tool: tool)
        }
        #expect(step("app_action", #"{"action":"call","app":"github","tool":"list_issues"}"#).outsideApp == "github")
        #expect(step("app_action", #"{"action":"call"}"#).outsideApp == nil)
        #expect(step("app_action", nil).outsideApp == nil)
        #expect(step("web_read", #"{"app":"github"}"#).outsideApp == nil)
    }
}
