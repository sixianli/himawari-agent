import Foundation

public enum DeviceAbilityChoice: String, Codable, Sendable, CaseIterable {
    case act = "do"
    case ask
    case never
}

public struct DeviceAbility: Codable, Sendable, Equatable, Identifiable {
    public let abilityId: String
    public let deviceId: String
    public let action: String
    public let title: LocalizedLine
    public let choice: DeviceAbilityChoice
    public let choices: [DeviceAbilityChoice]
    public let until: String?

    public var id: String { abilityId }

    public init(abilityId: String, deviceId: String, action: String, title: LocalizedLine, choice: DeviceAbilityChoice, choices: [DeviceAbilityChoice], until: String? = nil) {
        self.abilityId = abilityId
        self.deviceId = deviceId
        self.action = action
        self.title = title
        self.choice = choice
        self.choices = choices
        self.until = until
    }

    public var shownTitle: String {
        let line = title.localized()
        return line.isEmpty ? action : line
    }
}

public struct DeviceAbilityList: Decodable, Sendable {
    public let abilities: [DeviceAbility]
}
