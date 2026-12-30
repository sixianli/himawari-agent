import Foundation

public struct AppGrant: Codable, Sendable, Equatable, Identifiable {
    public let bundleId: String
    public let name: String
    public var id: String { bundleId }

    public init(bundleId: String, name: String) {
        self.bundleId = bundleId
        self.name = name
    }
}

public struct KeyShortcut: Codable, Sendable, Equatable {
    public static let optionModifier: UInt32 = 1 << 11
    public static let commandModifier: UInt32 = 1 << 8
    public static let shiftModifier: UInt32 = 1 << 9
    public static let controlModifier: UInt32 = 1 << 12
    public static let spaceKeyCode: UInt32 = 49

    public let keyCode: UInt32
    public let modifiers: UInt32
    public let key: String

    public init(keyCode: UInt32, modifiers: UInt32, key: String) {
        self.keyCode = keyCode
        self.modifiers = modifiers
        self.key = key
    }

    public static let optionSpace = KeyShortcut(keyCode: spaceKeyCode, modifiers: optionModifier, key: "space")

    public var hasModifier: Bool {
        modifiers & (Self.optionModifier | Self.commandModifier | Self.controlModifier) != 0
    }

    public var modifierSymbols: String {
        var symbols = ""
        if modifiers & Self.controlModifier != 0 { symbols += "⌃" }
        if modifiers & Self.optionModifier != 0 { symbols += "⌥" }
        if modifiers & Self.shiftModifier != 0 { symbols += "⇧" }
        if modifiers & Self.commandModifier != 0 { symbols += "⌘" }
        return symbols
    }
}

public struct MacAccessSettings: Codable, Sendable, Equatable {
    public var apps: [AppGrant]
    public var seesFrontmost: Bool
    public var seesMessages: Bool
    public var shortcut: KeyShortcut
    public var messagesAfterRow: Int64?

    public init(apps: [AppGrant] = [], seesFrontmost: Bool = true, seesMessages: Bool = false, shortcut: KeyShortcut = .optionSpace) {
        self.apps = apps
        self.seesFrontmost = seesFrontmost
        self.seesMessages = seesMessages
        self.shortcut = shortcut
    }

    public mutating func setSeesMessages(_ on: Bool) {
        seesMessages = on
        if !on { messagesAfterRow = nil }
    }

    @discardableResult
    public mutating func moveMessagesCursor(from expected: Int64?, to row: Int64) -> Bool {
        guard seesMessages, messagesAfterRow == expected else { return false }
        messagesAfterRow = row
        return true
    }

    public mutating func add(_ app: AppGrant) {
        apps.removeAll { $0.bundleId == app.bundleId }
        apps.append(app)
        apps.sort { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    public func allowsApp(_ bundleId: String) -> Bool {
        apps.contains { $0.bundleId == bundleId }
    }
}

public enum URLDecision: Sendable, Equatable {
    case allowed(URL)
    case notHTTPS
    case hostNotAllowed(String)
    case invalid
}

public enum URLPolicy {
    public static func decide(_ text: String, allowedHosts: [String]) -> URLDecision {
        guard let url = URL(string: text), let scheme = url.scheme?.lowercased() else { return .invalid }
        guard scheme == "https" else { return .notHTTPS }
        guard url.user == nil, url.password == nil, let host = url.host?.lowercased(), !host.isEmpty else { return .invalid }
        let allowed = allowedHosts.map { $0.lowercased() }
        guard allowed.contains(where: { host == $0 || host.hasSuffix("." + $0) }) else { return .hostNotAllowed(host) }
        return .allowed(url)
    }
}
