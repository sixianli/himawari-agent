import HimawariCore
import HimawariDesign
import SwiftUI
#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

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
            Circle().fill(color)
        }
    }
}

struct ChatTextPage: View {
    private let preferences = AppearancePreferences.shared
    @State private var pickingFont = false

    var body: some View {
        SettingsPage(title: M.chatTextTitle) {
            Section {
                ChatTextPreview()
                    .chatTextSetting(preferences)
            }
            Section {
                Picker(M.chatFontSection, selection: Binding(
                    get: { preferences.chatFont },
                    set: { preferences.choose(chatFont: $0) }
                )) {
                    ChatFontChoiceLabel(title: M.chatFontSystem + M.chatFontDefaultMark, detail: M.chatFontSystemDetail)
                        .tag(ChatFontChoice.system)
                    ChatFontChoiceLabel(title: M.chatFontSerif, detail: M.chatFontSerifDetail)
                        .tag(ChatFontChoice.serif)
                    if let family = preferences.chatFont.familyName {
                        ChatFontChoiceLabel(title: family, detail: M.chatFontOtherDetail)
                            .tag(ChatFontChoice.family(family))
                    }
                }
                .pickerStyle(.inline)
                .labelsHidden()
                #if os(iOS)
                Button { pickingFont = true } label: {
                    HerLinkLabel(title: M.chatFontOther)
                }
                .accessibilityIdentifier("chatText.otherFonts")
                #else
                InstalledFontPicker(preferences: preferences)
                #endif
            } header: {
                Text(M.chatFontSection).foregroundStyle(Color.hmMuted)
            }
            Section {
                ChatTextSizeSlider(preferences: preferences)
            } header: {
                Text(M.chatSizeSection).foregroundStyle(Color.hmMuted)
            } footer: {
                Text(M.chatSizeFooter).foregroundStyle(Color.hmMuted)
            }
        }
        #if os(iOS)
        .sheet(isPresented: $pickingFont) {
            SystemFontPicker { family in
                if let family { preferences.choose(chatFont: .family(family)) }
                pickingFont = false
            }
            .ignoresSafeArea()
        }
        #endif
    }
}

private struct ChatFontChoiceLabel: View {
    let title: String
    let detail: String

    var body: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Chat.listGap) {
            Text(title).foregroundStyle(Color.hmText)
            Text(detail)
                .hmType(DesignTokens.TypeScale.caption)
                .foregroundStyle(Color.hmMuted)
        }
    }
}

private struct ChatTextPreview: View {
    var body: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Chat.listMarkerGap) {
            line(M.chatPreviewZh, language: "zh-Hans")
            line(M.chatPreviewJa, language: "ja")
            line(M.chatPreviewEn, language: "en")
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chatText.preview")
    }

    private func line(_ text: String, language: String) -> some View {
        Text(verbatim: text)
            .chatType(DesignTokens.TypeScale.answer, script: ChatScript.of(text))
            .foregroundStyle(Color.hmText)
            .padding(.horizontal, DesignTokens.Chat.bubblePaddingX)
            .padding(.vertical, DesignTokens.Chat.bubblePaddingY)
            .background(DesignTokens.Colors.bubble.color, in: RoundedRectangle(cornerRadius: DesignTokens.Radius.bubble, style: .continuous))
            .environment(\.locale, Locale(identifier: language))
    }
}

private struct ChatTextSizeSlider: View {
    let preferences: AppearancePreferences

    var body: some View {
        let step = preferences.chatSizeStep
        VStack(alignment: .leading, spacing: DesignTokens.Chat.listGap) {
            Slider(
                value: Binding(get: { Double(step) }, set: { change(to: Int($0.rounded())) }),
                in: Double(ChatTextSize.steps.lowerBound)...Double(ChatTextSize.steps.upperBound),
                step: 1,
                neutralValue: Double(ChatTextSize.standard)
            ) {
                Text(M.chatSizeSection)
            } minimumValueLabel: {
                Text(verbatim: "A").font(.footnote)
            } maximumValueLabel: {
                Text(verbatim: "A").font(.title2)
            } tick: { value in
                SliderTick(value)
            }
            .accessibilityValue(Text(M.chatSizeName(step)))
            .accessibilityIdentifier("chatText.size")
            HStack {
                Text(M.chatSizeCompared)
                Spacer()
                Text(M.chatSizeName(step)).fontWeight(.semibold)
            }
            .hmType(DesignTokens.TypeScale.caption)
            .foregroundStyle(Color.hmMuted)
        }
    }

    private func change(to step: Int) {
        let step = ChatTextSize.clamped(step)
        guard step != preferences.chatSizeStep else { return }
        preferences.choose(chatSizeStep: step)
        Haptics.shared.report(step == ChatTextSize.standard ? .textSizeStandard : .textSizeStep)
    }
}

#if os(iOS)
private struct SystemFontPicker: UIViewControllerRepresentable {
    let picked: (String?) -> Void

    func makeUIViewController(context: Context) -> UIFontPickerViewController {
        let configuration = UIFontPickerViewController.Configuration()
        configuration.includeFaces = false
        let picker = UIFontPickerViewController(configuration: configuration)
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ controller: UIFontPickerViewController, context: Context) {
        context.coordinator.picked = picked
    }

    func makeCoordinator() -> Coordinator {
        Coordinator(picked: picked)
    }

    @MainActor
    final class Coordinator: NSObject, UIFontPickerViewControllerDelegate {
        var picked: (String?) -> Void

        init(picked: @escaping (String?) -> Void) {
            self.picked = picked
        }

        func fontPickerViewControllerDidPickFont(_ viewController: UIFontPickerViewController) {
            picked(viewController.selectedFontDescriptor?.object(forKey: .family) as? String)
        }

        func fontPickerViewControllerDidCancel(_ viewController: UIFontPickerViewController) {
            picked(nil)
        }
    }
}
#endif

#if os(macOS)
private struct InstalledFontPicker: View {
    let preferences: AppearancePreferences
    @State private var families: [String] = []

    var body: some View {
        Picker(M.chatFontOther, selection: Binding(
            get: { preferences.chatFont.familyName },
            set: { if let family = $0 { preferences.choose(chatFont: .family(family)) } }
        )) {
            if preferences.chatFont.familyName == nil { Text(verbatim: "—").tag(String?.none) }
            ForEach(families, id: \.self) { Text(verbatim: $0).tag(String?.some($0)) }
        }
        .accessibilityIdentifier("chatText.otherFonts")
        .onAppear { families = NSFontManager.shared.availableFontFamilies }
    }
}
#endif
