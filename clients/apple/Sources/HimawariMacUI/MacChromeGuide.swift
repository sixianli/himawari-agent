#if os(macOS)
import AppKit
import HimawariDesign
import SwiftUI

struct MacChromeGuide: View {
    let chrome: MacChromeModel
    let close: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Mac.guideGap) {
            if chrome.state == .connected {
                installed
            } else {
                steps
            }
        }
        .padding(DesignTokens.Mac.guidePadding)
        .frame(width: DesignTokens.Mac.guideWidth, alignment: .leading)
        .task { await chrome.watch() }
    }

    @ViewBuilder
    private var steps: some View {
        HStack {
            title(L.text("guide.chrome.title"))
            Spacer()
            Button(role: .close, action: close)
                .buttonBorderShape(.circle)
        }
        step(.number1, L.text("guide.chrome.step1"), L.text("guide.chrome.step1.detail"))
        VStack(alignment: .leading, spacing: DesignTokens.Mac.guideStepGap) {
            step(.number2, L.text("guide.chrome.step2"), L.text("guide.chrome.step2.detail"))
            if let folder = chrome.extensionFolder { ExtensionChip(folder: folder) }
        }
        Button(L.text("guide.chrome.reveal")) { chrome.revealExtension() }
            .buttonStyle(.link)
            .accessibilityIdentifier("guide.chrome.reveal")
    }

    @ViewBuilder
    private var installed: some View {
        Label {
            title(L.text("guide.chrome.done"))
        } icon: {
            Icon(.circleCheck, size: DesignTokens.Mac.guideStep)
        }
        Text(L.text("guide.chrome.done.detail"))
            .hmType(DesignTokens.TypeScale.body)
            .foregroundStyle(Color.hmMuted)
        HStack {
            Spacer()
            Button(L.text("guide.chrome.finish"), action: close)
                .keyboardShortcut(.defaultAction)
        }
    }

    private func title(_ text: String) -> some View {
        Text(text)
            .hmType(DesignTokens.TypeScale.macChecklistTitle)
            .foregroundStyle(Color.hmText)
            .accessibilityAddTraits(.isHeader)
    }

    private func step(_ number: IconName, _ title: String, _ detail: String) -> some View {
        HStack(alignment: .top, spacing: DesignTokens.Mac.guideStepGap) {
            Icon(number, size: DesignTokens.Mac.guideStep).foregroundStyle(Color.hmText)
            VStack(alignment: .leading, spacing: DesignTokens.Mac.guideTextGap) {
                Text(title)
                    .hmType(DesignTokens.TypeScale.body)
                    .foregroundStyle(Color.hmText)
                Text(detail)
                    .hmType(DesignTokens.TypeScale.secondary)
                    .foregroundStyle(Color.hmMuted)
            }
            .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }
}

private struct ExtensionChip: View {
    let folder: URL

    var body: some View {
        HStack(spacing: DesignTokens.Mac.guideStepGap) {
            SunflowerMark()
                .frame(width: DesignTokens.Mac.guideChipIcon, height: DesignTokens.Mac.guideChipIcon)
                .accessibilityHidden(true)
            Text(L.text("guide.chrome.extension")).hmType(DesignTokens.TypeScale.body)
        }
        .foregroundStyle(Color.hmText)
        .padding(.horizontal, DesignTokens.Mac.guideChipPaddingX)
        .padding(.vertical, DesignTokens.Mac.guideChipPaddingY)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.hmFill, in: .rect(cornerRadius: DesignTokens.Mac.guideChipRadius, style: .continuous))
        .contentShape(.rect(cornerRadius: DesignTokens.Mac.guideChipRadius, style: .continuous))
        .overlay { FolderDragSource(folder: folder).accessibilityHidden(true) }
        .accessibilityElement(children: .combine)
        .accessibilityHint(L.text("guide.chrome.step2.detail"))
        .accessibilityIdentifier("guide.chrome.extension")
    }
}

private final class FirstClickHostingView<Content: View>: NSHostingView<Content> {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

@MainActor
final class MacChromeGuideWindow {
    private let chrome: MacChromeModel
    private var panel: NSPanel?

    init(chrome: MacChromeModel) {
        self.chrome = chrome
    }

    func show() {
        let panel = panel ?? makePanel()
        self.panel = panel
        if let frame = NSScreen.main?.visibleFrame {
            panel.setFrameTopLeftPoint(NSPoint(
                x: frame.maxX - DesignTokens.Mac.guideWidth - DesignTokens.Mac.guideEdge,
                y: frame.maxY - DesignTokens.Mac.guideEdge
            ))
        }
        panel.orderFrontRegardless()
    }

    private func close() {
        panel?.orderOut(nil)
        panel = nil
    }

    private func makePanel() -> NSPanel {
        let panel = NSPanel(contentRect: .zero, styleMask: [.titled, .nonactivatingPanel, .fullSizeContentView], backing: .buffered, defer: true)
        panel.titleVisibility = .hidden
        panel.titlebarAppearsTransparent = true
        panel.isFloatingPanel = true
        panel.level = .floating
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        let host = FirstClickHostingView(rootView: MacChromeGuide(chrome: chrome) { [weak self] in self?.close() }.ignoresSafeArea())
        host.sizingOptions = [.preferredContentSize]
        panel.contentView = host
        return panel
    }
}
#endif
