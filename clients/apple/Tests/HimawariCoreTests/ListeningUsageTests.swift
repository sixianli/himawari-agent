import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import HimawariCore

@Suite struct ListeningUsageTests {
    private func api(_ exchange: RecordingExchange) throws -> DeviceAPI {
        let http = DeviceHTTPClient(exchange: exchange, now: { Date(timeIntervalSince1970: 1_800_000_000) })
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test/")), deviceId: "dev_AAAAAAAAAAAAAAAAAAAAAA", deviceKey: try SoftwareKeySigner()))
        return DeviceAPI(http: http)
    }

    @Test func countsOnlyTheBatteryUsedWhileListeningOffTheCharger() {
        var meter = ListeningBatteryMeter(day: "2026-11-13")
        meter.sample(level: 0.80, charging: false, listening: true, day: "2026-11-13")
        meter.sample(level: 0.77, charging: false, listening: true, day: "2026-11-13")
        meter.sample(level: 0.70, charging: false, listening: false, day: "2026-11-13")
        meter.sample(level: 0.60, charging: false, listening: true, day: "2026-11-13")
        meter.sample(level: 0.65, charging: true, listening: true, day: "2026-11-13")
        meter.sample(level: 0.64, charging: false, listening: true, day: "2026-11-13")
        meter.sample(level: 0.615, charging: false, listening: true, day: "2026-11-13")
        #expect(meter.usedPercent == 5)
        meter.sample(level: 0.5, charging: false, listening: true, day: "2026-11-14")
        #expect(meter.usedPercent == 0)
        meter.sample(level: nil, charging: false, listening: true, day: "2026-11-14")
        meter.sample(level: 0.4, charging: false, listening: true, day: "2026-11-14")
        #expect(meter.usedPercent == 0)
    }

    @Test func readsTheTwoListeningLimitsAndReportsBatteryAsAWholePercent() async throws {
        let usage = """
        {"day":"2026-11-13","resetsAt":"2026-11-13T15:00:00.000Z","warnPermille":800,"limits":[
        {"key":"perception.audio.daily","unit":"milliseconds","limit":57600000,"used":57600000,"resetsAt":"2026-11-13T15:00:00.000Z"},
        {"key":"device.battery.listening","unit":"percent","limit":null,"used":3,"resetsAt":"2026-11-13T15:00:00.000Z"},
        {"key":"perception.records.daily","unit":"records","limit":20000,"used":5}]}
        """
        let exchange = RecordingExchange([
            HTTPExchangeResponse(status: 200, body: Data(usage.utf8)),
            HTTPExchangeResponse(status: 200, body: Data(#"{"accepted":true}"#.utf8)),
        ])
        let api = try api(exchange)
        let limits = try await api.listeningLimits()
        #expect(limits.audioSpent)
        #expect(limits.audio?.resetsAt == Date(timeIntervalSince1970: 1_794_582_000))
        #expect(!limits.batterySpent(usedPercent: 99))
        #expect(ListeningLimits(audio: nil, battery: .init(limit: 10, used: 0, resetsAt: nil)).batterySpent(usedPercent: 10))
        try await api.reportListeningBattery(usedPercent: 140)
        let sent = try #require(exchange.requests.last)
        #expect(sent.url?.path == "/api/device/v1/usage/report")
        let data = try #require(sent.httpBody)
        let body = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Int])
        #expect(body == ["device.battery.listening": 100])
    }

    @Test func stopsOnTheAudioLimitOrWhenTheServerSaysHearingIsOff() async throws {
        let response = #"{"outcomes":[{"id":"perception:a","outcome":"stored"}],"reached":["perception.audio.daily"]}"#
        let exchange = RecordingExchange([HTTPExchangeResponse(status: 200, body: Data(response.utf8))])
        let result = try await api(exchange).upload(heard: [])
        #expect(result.outcomes == ["perception:a": .stored])
        #expect(result.refusal == .dailyAudioLimit)
        #expect(HeardUploadResult(outcomes: ["a": .senseOff], reached: []).refusal == .senseOff)
        #expect(HeardUploadResult(outcomes: ["a": .stored], reached: []).refusal == nil)
    }

    @Test func listensOnlyForItsNameOnceTheBatteryBudgetIsSpent() {
        let t0 = Date(timeIntervalSince1970: 0)
        var session = ListeningSession()
        session.handle(.ownerStarted(at: t0))
        let spent = session.handle(.power(batteryPercent: 80, charging: false, hot: false, budgetSpent: true))
        #expect(spent.state == .listening(since: t0, mode: .nameOnly, downgrade: .batteryBudget))
        #expect(spent.notice == .downgraded(.batteryBudget))
    }
}
