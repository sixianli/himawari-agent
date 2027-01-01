#if canImport(AlarmKit)
import AlarmKit
import Foundation
import HimawariCore
import HimawariDesign
import SwiftUI

struct HimawariAlarmMetadata: AlarmMetadata {}

public struct AlarmPermission: DevicePermission {
    public var id: String { "alarms" }
    public var name: LocalizedLine { line("闹钟", "Alarms", "アラーム") }
    public var settingsPath: LocalizedLine { SettingsPath.app }
    public var ask: LocalizedLine { line("想帮你设闹钟", "Wants to set alarms for you", "アラームを設定させてください") }
    public var purpose: LocalizedLine {
        line("你让 Himawari 设闹钟时，Himawari 在这台 iPhone 上替你设，到点会像系统闹钟一样响，静音和专注模式下也响。",
             "When you ask Himawari to set an alarm, it sets it on this iPhone. It rings like a system alarm, even in silent mode or Focus.",
             "アラームを頼むと、この iPhone に設定します。消音モードや集中モードでもシステムのアラームと同じように鳴ります。")
    }

    public func status() async -> DevicePermissionStatus {
        SystemAnswers.thisLaunch.status(of: id, system: Self.system())
    }

    private static func system() -> DevicePermissionStatus {
        switch AlarmManager.shared.authorizationState {
        case .authorized: .authorized
        case .notDetermined: .notDetermined
        default: .denied
        }
    }

    public func statusAfterSettings() async -> DevicePermissionStatus { await request() }

    public func request() async -> DevicePermissionStatus {
        await SystemAnswers.thisLaunch.ask(id, system: { Self.system() }) {
            try await AlarmManager.shared.requestAuthorization() == .authorized
        }
    }
}

public final class AlarmActions: DeviceActionHandler, @unchecked Sendable {
    public let names = ["alarm.list", "alarm.set"]
    public let readOnly: Set<String> = ["alarm.list"]
    public let permission: DevicePermission = AlarmPermission()

    public init() {}

    static func alarmId(_ actionId: String) -> UUID? {
        let hex = Array(actionId.dropFirst("dact_".count))
        guard actionId.hasPrefix("dact_"), hex.count == 32 else { return nil }
        let text = String(hex)
        let parts = [text.prefix(8), text.dropFirst(8).prefix(4), text.dropFirst(12).prefix(4), text.dropFirst(16).prefix(4), text.dropFirst(20)]
        return UUID(uuidString: parts.joined(separator: "-"))
    }

    public func snapshot(_ delivery: DeviceActionDelivery) async throws -> JSONObject? { [:] }

    public func perform(_ delivery: DeviceActionDelivery) async throws -> JSONObject {
        if delivery.action == "alarm.list" { return try Self.list(within: delivery.resultMaximumBytes) }
        guard let id = Self.alarmId(delivery.id) else { throw DeviceActionFailure(.badArguments) }
        let args = delivery.args
        let date = try args.localDate("time")
        let title = try args.optionalString("label") ?? delivery.detail.localized()
        let stop = AlarmButton(text: LocalizedStringResource(stringLiteral: Self.stopTitle), textColor: Color.hmOnText, systemImageName: "stop.circle")
        let alert = AlarmPresentation.Alert(title: LocalizedStringResource(stringLiteral: title), stopButton: stop)
        let attributes = AlarmAttributes<HimawariAlarmMetadata>(presentation: AlarmPresentation(alert: alert), tintColor: Color.hmText)
        let configuration = AlarmManager.AlarmConfiguration<HimawariAlarmMetadata>(schedule: .fixed(date), attributes: attributes)
        let alarm = try await AlarmManager.shared.schedule(id: id, configuration: configuration)
        return Self.describe(alarm, label: title)
    }

    static func list(within limit: Int?) throws -> JSONObject {
        let alarms = try AlarmManager.shared.alarms.map { Self.describe($0, label: nil) }
        let sorted = alarms.sorted { ($0["time"]?.string ?? "~") < ($1["time"]?.string ?? "~") }
        return DeviceActionListing.fit(sorted, as: "alarms", within: limit)
    }

    public func readBack(_ delivery: DeviceActionDelivery, made: JSONObject?) async throws -> DeviceActionReading {
        guard delivery.action != "alarm.list", let id = Self.alarmId(delivery.id) else { return .unreadable }
        let alarms = try AlarmManager.shared.alarms
        guard let alarm = alarms.first(where: { $0.id == id }) else { return .differs(["absent": .bool(true)]) }
        let found = Self.describe(alarm, label: made?["label"]?.string)
        let wanted = try delivery.args.localDate("time")
        if case let .fixed(date) = alarm.schedule, abs(date.timeIntervalSince(wanted)) < 1 { return .matches(found) }
        return .differs(found)
    }

    static var stopTitle: String {
        switch AnswerLocale.matching(preferredLanguages: Locale.preferredLanguages) {
        case .chinese: "停止"
        case .english: "Stop"
        case .japanese: "停止"
        }
    }

    static func describe(_ alarm: Alarm, label: String?) -> JSONObject {
        var value: JSONObject = ["alarmId": .string(alarm.id.uuidString), "state": .string(String(describing: alarm.state))]
        if case let .fixed(date) = alarm.schedule { value["time"] = .string(DeviceActionTime.localText(date)) }
        if let label { value["label"] = .string(label) }
        return value
    }
}
#endif
