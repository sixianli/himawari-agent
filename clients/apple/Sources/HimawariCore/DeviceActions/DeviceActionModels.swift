import Foundation

public typealias LocalizedLine = [String: String]

public extension Dictionary where Key == String, Value == String {
    func localized(_ locale: AnswerLocale = .matching(preferredLanguages: Locale.preferredLanguages)) -> String {
        if let line = self[locale.rawValue], !line.isEmpty { return line }
        for fallback in AnswerLocale.allCases {
            if let line = self[fallback.rawValue], !line.isEmpty { return line }
        }
        return ""
    }
}

public enum DeviceActionMode: String, Codable, Sendable {
    case perform
    case verify
}

public enum DeviceActionReadBackKind: String, Codable, Sendable {
    case none
    case readItem = "read_item"
    case confirmAbsent = "confirm_absent"
    case readState = "read_state"
}

public struct DeviceActionDelivery: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let mode: DeviceActionMode
    public let action: String
    public let schemaVersion: Int
    public let arguments: JSONObject
    public let ownerPresence: Bool
    public let readBack: DeviceActionReadBackKind
    public let snapshotBefore: Bool
    public let reversible: Bool
    public let risk: String
    public let expiresAt: String
    public let detail: LocalizedLine
    public let confirmLabel: LocalizedLine?
    public let declineLabel: LocalizedLine?
    public let resultMaximumBytes: Int?

    public init(
        id: String,
        mode: DeviceActionMode,
        action: String,
        schemaVersion: Int,
        arguments: JSONObject,
        ownerPresence: Bool,
        readBack: DeviceActionReadBackKind,
        snapshotBefore: Bool,
        reversible: Bool,
        risk: String,
        expiresAt: String,
        detail: LocalizedLine,
        confirmLabel: LocalizedLine? = nil,
        declineLabel: LocalizedLine? = nil,
        resultMaximumBytes: Int? = nil
    ) {
        self.id = id
        self.mode = mode
        self.action = action
        self.schemaVersion = schemaVersion
        self.arguments = arguments
        self.ownerPresence = ownerPresence
        self.readBack = readBack
        self.snapshotBefore = snapshotBefore
        self.reversible = reversible
        self.risk = risk
        self.expiresAt = expiresAt
        self.detail = detail
        self.confirmLabel = confirmLabel
        self.declineLabel = declineLabel
        self.resultMaximumBytes = resultMaximumBytes
    }

    public var expiry: Date? { DeviceActionTime.parse(expiresAt) }

    public var checkingOnly: DeviceActionDelivery {
        DeviceActionDelivery(
            id: id, mode: .verify, action: action, schemaVersion: schemaVersion, arguments: arguments,
            ownerPresence: ownerPresence, readBack: readBack, snapshotBefore: snapshotBefore, reversible: reversible,
            risk: risk, expiresAt: expiresAt, detail: detail, confirmLabel: confirmLabel, declineLabel: declineLabel,
            resultMaximumBytes: resultMaximumBytes
        )
    }
}

public enum DeviceActionOutcome: String, Codable, Sendable {
    case succeeded
    case failed
    case resultUnknown = "result_unknown"
}

public struct DeviceActionReport: Codable, Sendable, Equatable {
    public let id: String
    public let outcome: DeviceActionOutcome
    public let readBack: Bool
    public let evidence: JSONObject?
    public let reason: String?
    public let needs: DeviceAccessNeed?

    public init(id: String, outcome: DeviceActionOutcome, readBack: Bool, evidence: JSONObject?, reason: String?, needs: DeviceAccessNeed? = nil) {
        self.id = id
        self.outcome = outcome
        self.readBack = readBack
        self.evidence = evidence
        self.reason = outcome == .succeeded ? nil : reason
        self.needs = outcome == .failed ? needs : nil
    }
}

public enum DeviceActionReportReply: Sendable, Equatable {
    case recorded(state: String, replayed: Bool)
    case refused(status: Int, code: String?)
}

public enum DeviceActionTime {
    public static func stamp(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        formatter.timeZone = TimeZone(identifier: "UTC")
        return formatter.string(from: date)
    }

    public static func parse(_ text: String) -> Date? {
        Timestamp.parse(text)
    }

    public static func localDate(_ text: String, in timeZone: TimeZone = .current) -> Date? {
        guard text.wholeMatch(of: /\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?/) != nil else { return nil }
        let parts = text.split(separator: "T")
        guard let day = parts.first else { return nil }
        let dayParts = day.split(separator: "-").compactMap { Int($0) }
        guard dayParts.count == 3 else { return nil }
        var components = DateComponents()
        components.timeZone = timeZone
        components.year = dayParts[0]
        components.month = dayParts[1]
        components.day = dayParts[2]
        if parts.count == 2 {
            let clock = parts[1].split(separator: ":").compactMap { Int($0) }
            guard clock.count == 2 else { return nil }
            components.hour = clock[0]
            components.minute = clock[1]
        } else {
            components.hour = 0
            components.minute = 0
        }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        guard let date = calendar.date(from: components) else { return nil }
        let back = calendar.dateComponents([.year, .month, .day, .hour, .minute], from: date)
        guard back.year == components.year, back.month == components.month, back.day == components.day,
              back.hour == components.hour, back.minute == components.minute else { return nil }
        return date
    }

    public static func localText(_ date: Date, in timeZone: TimeZone = .current) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let c = calendar.dateComponents([.year, .month, .day, .hour, .minute], from: date)
        return String(format: "%04d-%02d-%02dT%02d:%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0, c.hour ?? 0, c.minute ?? 0)
    }
}
