import Foundation
import Observation
import SwiftUI

public enum AppearanceChoice: String, CaseIterable, Sendable {
    case system
    case light
    case dark

    public var colorScheme: ColorScheme? {
        switch self {
        case .system: nil
        case .light: .light
        case .dark: .dark
        }
    }
}

@Observable
public final class AppearancePreferences: @unchecked Sendable {
    public static let shared = AppearancePreferences()

    public static let appearanceKey = "himawari.appearance.mode"
    public static let bubbleKey = "himawari.appearance.ownerBubble"
    public static let defaultBubbleId = "default"

    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let presets: [BubbleOwnerPreset]

    public private(set) var appearance: AppearanceChoice
    public private(set) var bubbleId: String

    public init(defaults: UserDefaults = .standard, presets: [BubbleOwnerPreset] = DesignTokens.BubbleOwnerPresets.all) {
        self.defaults = defaults
        self.presets = presets
        appearance = defaults.string(forKey: Self.appearanceKey).flatMap(AppearanceChoice.init(rawValue:)) ?? .system
        let stored = defaults.string(forKey: Self.bubbleKey) ?? Self.defaultBubbleId
        bubbleId = presets.contains { $0.id == stored } ? stored : Self.defaultBubbleId
    }

    public func choose(appearance: AppearanceChoice) {
        self.appearance = appearance
        defaults.set(appearance.rawValue, forKey: Self.appearanceKey)
    }

    public func choose(bubbleId id: String) {
        guard id == Self.defaultBubbleId || presets.contains(where: { $0.id == id }) else { return }
        bubbleId = id
        defaults.set(id, forKey: Self.bubbleKey)
    }

    public var preset: BubbleOwnerPreset? {
        presets.first { $0.id == bubbleId }
    }

    public var ownerBubble: PaletteToken {
        preset?.bubble ?? DesignTokens.Colors.bubbleOwner
    }

    public var onOwnerBubble: PaletteToken {
        preset?.onBubble ?? DesignTokens.Colors.onBubbleOwner
    }
}
