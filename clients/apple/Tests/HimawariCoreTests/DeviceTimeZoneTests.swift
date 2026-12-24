import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import HimawariCore

@MainActor
@Suite struct DeviceTimeZoneTests {
    private let answer = HTTPExchangeResponse(status: 200, body: Data(#"{"timeZone":"Europe/London"}"#.utf8))

    private func api(_ exchange: RecordingExchange) throws -> DeviceAPI {
        let http = DeviceHTTPClient(exchange: exchange, now: { Date(timeIntervalSince1970: 1_800_000_000.25) })
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test")), deviceId: "dev_AAAAAAAAAAAAAAAAAAAAAA", deviceKey: try SoftwareKeySigner()))
        return DeviceAPI(http: http)
    }

    private func sent(_ request: URLRequest) throws -> [String: String]? {
        try JSONSerialization.jsonObject(with: try #require(request.httpBody)) as? [String: String]
    }

    @Test func reportSendsTheZoneNameAndWhenTheOwnerUsedTheDevice() async throws {
        let exchange = RecordingExchange([answer])
        let owner = try await api(exchange).reportTimeZone("Europe/London", usedAt: Date(timeIntervalSince1970: 1_800_000_000.75))
        let request = try #require(exchange.requests.first)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.path == "/api/device/v1/time-zone")
        #expect(try sent(request) == ["timeZone": "Europe/London", "usedAt": "2027-01-15T08:00:00.750Z"])
        #expect(owner == "Europe/London")
    }

    @Test func usingTheAppReportsTheZoneTheDeviceIsInNow() async throws {
        let exchange = RecordingExchange([answer])
        let reporter = DeviceTimeZoneReporter(api: try api(exchange), inForeground: { true }, zone: { "Europe/London" })
        await reporter.ownerUsedNow().value
        let request = try #require(exchange.requests.first)
        #expect(try sent(request) == ["timeZone": "Europe/London", "usedAt": "2027-01-15T08:00:00.250Z"])
    }

    @Test func theReportCarriesTheScreenThePagesWillBeShownOn() async throws {
        let exchange = RecordingExchange([answer])
        let reporter = DeviceTimeZoneReporter(api: try api(exchange), inForeground: { true }, zone: { "Europe/London" }, screen: { OwnerScreen(width: 402, height: 688.4, scale: 3, mobile: true) })
        await reporter.ownerUsedNow().value
        let body = try JSONSerialization.jsonObject(with: try #require(exchange.requests.first?.httpBody)) as? NSDictionary
        #expect(body?["screen"] as? NSDictionary == ["width": 402, "height": 688, "scale": 3, "mobile": true])
    }

    @Test func aZoneChangeWhileTheAppIsOpenIsReportedFromTheSystemNotification() async throws {
        let exchange = RecordingExchange([answer])
        let center = NotificationCenter()
        let reporter = DeviceTimeZoneReporter(api: try api(exchange), inForeground: { true }, center: center, zone: { "Europe/London" })
        reporter.start()
        defer { reporter.stop() }
        center.post(name: .NSSystemTimeZoneDidChange, object: nil)
        for _ in 0..<100 where exchange.requests.isEmpty {
            try await Task.sleep(for: .milliseconds(20))
        }
        #expect(exchange.requests.count == 1)
        #expect(try sent(try #require(exchange.requests.first))?["timeZone"] == "Europe/London")
    }

    @Test func reverseAZoneChangeWhileTheAppIsInTheBackgroundIsNotReported() async throws {
        let exchange = RecordingExchange([answer])
        let reporter = DeviceTimeZoneReporter(api: try api(exchange), inForeground: { false }, zone: { "Europe/London" })
        #expect(reporter.systemTimeZoneChanged() == nil)
        #expect(exchange.requests.isEmpty)
    }
}
