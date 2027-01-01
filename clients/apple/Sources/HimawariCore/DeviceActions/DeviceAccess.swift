import Foundation

public struct DeviceAccess: Codable, Sendable, Equatable {
    public enum State: String, Codable, Sendable {
        case notAsked = "not_asked"
        case denied
        case off
        case allowed
        case unknown
    }

    public let id: String
    public let name: LocalizedLine
    public let state: State

    public init(id: String, name: LocalizedLine, state: State) {
        self.id = id
        self.name = name
        self.state = state
    }
}

public struct DeviceAccessNeed: Codable, Sendable, Equatable {
    public let id: String
    public let name: LocalizedLine
    public let ask: LocalizedLine

    public init(id: String, name: LocalizedLine, ask: LocalizedLine) {
        self.id = id
        self.name = name
        self.ask = ask
    }
}

public enum DeviceAccessStep: Sendable, Equatable {
    case systemAsks
    case chooseFolder
    case turnOn
    case settings(page: String?)
    case health(page: String)

    public static func usual(from status: DevicePermissionStatus) -> DeviceAccessStep? {
        switch status {
        case .notDetermined: .systemAsks
        case .denied: .settings(page: nil)
        case .switchedOff: .turnOn
        case .authorized, .unavailable: nil
        }
    }

    public var leavesApp: Bool {
        switch self {
        case .settings, .health: true
        case .systemAsks, .chooseFolder, .turnOn: false
        }
    }
}

public enum DeviceAccessAction {
    public static let name = "access.ask"
    static let argument = "access"
}

struct DeviceAccessAsked: Codable, Sendable, Equatable {
    static let most = 100

    let access: String
    let alreadyGiven: Bool
    let at: Date
}
