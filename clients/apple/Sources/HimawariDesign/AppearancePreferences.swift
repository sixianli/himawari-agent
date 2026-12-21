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
    public static let chatFontKey = "himawari.appearance.chatFont"
    public static let chatSizeStepKey = "himawari.appearance.chatSizeStep"

    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let presets: [BubbleOwnerPreset]

    public private(set) var appearance: AppearanceChoice
    public private(set) var bubbleId: String
    public private(set) var chatFont: ChatFontChoice
    public private(set) var chatSizeStep: Int

    public init(defaults: UserDefaults = .standard, presets: [BubbleOwnerPreset] = DesignTokens.BubbleOwnerPresets.all) {
        self.defaults = defaults
        self.presets = presets
        appearance = defaults.string(forKey: Self.appearanceKey).flatMap(AppearanceChoice.init(rawValue:)) ?? .system
        let stored = defaults.string(forKey: Self.bubbleKey) ?? Self.defaultBubbleId
        bubbleId = presets.contains { $0.id == stored } ? stored : Self.defaultBubbleId
        chatFont = ChatFontChoice(stored: defaults.string(forKey: Self.chatFontKey))
        chatSizeStep = ChatTextSize.clamped(defaults.integer(forKey: Self.chatSizeStepKey))
    }

    public func choose(chatFont: ChatFontChoice) {
        self.chatFont = chatFont
        defaults.set(chatFont.stored, forKey: Self.chatFontKey)
    }

    public func choose(chatSizeStep step: Int) {
        let step = ChatTextSize.clamped(step)
        guard step != chatSizeStep else { return }
        chatSizeStep = step
        defaults.set(step, forKey: Self.chatSizeStepKey)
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

struct ChatTextSetting: ViewModifier {
    let preferences: AppearancePreferences
    @Environment(\.dynamicTypeSize) private var systemSize

    func body(content: Content) -> some View {
        content
            .dynamicTypeSize(ChatTextSize.shifted(systemSize, by: preferences.chatSizeStep))
            .environment(\.chatFont, preferences.chatFont)
            .environment(\.chatSizeStep, preferences.chatSizeStep)
    }
}

extension View {
    @ViewBuilder
    public func chatTextSetting(_ preferences: AppearancePreferences = .shared) -> some View {
        #if DEBUG
        if FontExperiment.skipsSetting {
            self
        } else {
            modifier(ChatTextSetting(preferences: preferences))
        }
        #else
        modifier(ChatTextSetting(preferences: preferences))
        #endif
    }
}
