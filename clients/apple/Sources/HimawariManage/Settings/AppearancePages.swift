import HimawariDesign
import SwiftUI

struct AppearancePage: View {
    private let preferences = AppearancePreferences.shared

    var body: some View {
        SettingsPage(title: M.appearanceTitle) {
            Section {
                Picker(M.appearanceTitle, selection: Binding(
                    get: { preferences.appearance },
                    set: { preferences.choose(appearance: $0) }
                )) {
                    ForEach(AppearanceChoice.allCases, id: \.self) { choice in
                        Text(M.appearanceName(choice)).tag(choice)
                    }
                }
                .pickerStyle(.inline)
                .labelsHidden()
            } footer: {
                Text(M.appearanceFooter).foregroundStyle(Color.hmMuted)
            }
        }
    }
}

struct BubbleColorPage: View {
    private let preferences = AppearancePreferences.shared

    var body: some View {
        SettingsPage(title: M.bubbleColorTitle) {
            Section {
                Picker(M.bubbleColorTitle, selection: Binding(
                    get: { preferences.bubbleId },
                    set: { preferences.choose(bubbleId: $0) }
                )) {
                    BubbleColorChoice(title: M.bubbleColorDefault, color: DesignTokens.Colors.bubbleOwner.color)
                        .tag(AppearancePreferences.defaultBubbleId)
                    ForEach(DesignTokens.BubbleOwnerPresets.all) { preset in
                        BubbleColorChoice(title: M.bubblePresetTitle(preset), color: preset.bubble.color)
                            .tag(preset.id)
                    }
                }
                .pickerStyle(.inline)
                .labelsHidden()
            } footer: {
                Text(M.bubbleColorFooter).foregroundStyle(Color.hmMuted)
            }
        }
    }
}

private struct BubbleColorChoice: View {
    let title: String
    let color: Color

    var body: some View {
        Label {
            Text(title).foregroundStyle(Color.hmText)
        } icon: {
            Circle().fill(color).overlay(Circle().strokeBorder(Color.hmText.opacity(0.4), lineWidth: 1))
        }
    }
}
