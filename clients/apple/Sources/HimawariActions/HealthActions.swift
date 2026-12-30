#if os(iOS) && canImport(HealthKit)
import Foundation
import HimawariCore
import HimawariHealth

public struct HealthPermission: DevicePermission {
    public var id: String { "health" }
    public var name: LocalizedLine { line("健康", "Health", "ヘルスケア") }
    public var settingsPath: LocalizedLine { SettingsPath.app }
    public var shownToOwner: Bool { false }
    public var purpose: LocalizedLine {
        line("你问到健康时，Himawari 当场从这台 iPhone 的“健康”里读。服务器上另留最近 30 天、每种每天一个数，只在读不到手机时用。",
             "When you ask about your health, Himawari reads Health on this iPhone right then. The server also keeps one number per kind per day for the last 30 days, used only when the iPhone can't be read.",
             "健康について聞くと、この iPhone の「ヘルスケア」をその場で読みます。サーバーには直近30日分を種類ごとに1日1つだけ残し、iPhone を読めないときだけ使います。")
    }

    public func status() async -> DevicePermissionStatus {
        guard HealthReader.shared.isAvailable else { return .unavailable }
        return await HealthReader.shared.hasAskedForEverything() ? .authorized : .notDetermined
    }

    public func request() async -> DevicePermissionStatus {
        await HealthReader.shared.ask()
        return await status()
    }
}

public final class HealthActions: DeviceActionHandler, @unchecked Sendable {
    static let locked = "HEALTH_LOCKED"
    static let switchedOff = "HEALTH_SWITCHED_OFF"

    public let names = ["health.read"]
    public let readOnly: Set<String> = ["health.read"]
    public let permission: DevicePermission = HealthPermission()
    private let isOn: @Sendable () -> Bool?

    public init(isOn: @escaping @Sendable () -> Bool?) {
        self.isOn = isOn
    }

    public func snapshot(_ delivery: DeviceActionDelivery) async throws -> JSONObject? { [:] }

    public func perform(_ delivery: DeviceActionDelivery) async throws -> JSONObject {
        let from = try delivery.args.localDate("from")
        let to = try delivery.args.localDate("to").addingTimeInterval(60)
        let kinds = try delivery.args.optionalStrings("kinds")
        let each = try delivery.args.optionalString("each").map(HealthReading.Step.init(rawValue:)) ?? .total
        guard to > from, let each else { throw DeviceActionFailure(.badArguments) }
        guard let on = isOn() else { throw DeviceActionFailure(.system(Self.locked)) }
        guard on else { throw DeviceActionFailure(.system(Self.switchedOff)) }
        do {
            return try await HealthReader.shared.answer(HealthQuestion(from: from, to: to, kinds: kinds, each: each), within: delivery.resultMaximumBytes)
        } catch HealthReadError.locked {
            throw DeviceActionFailure(.system(Self.locked))
        }
    }

    public func readBack(_ delivery: DeviceActionDelivery, made: JSONObject?) async throws -> DeviceActionReading {
        .unreadable
    }
}
#endif
