#if os(macOS)
import AppKit
import HimawariCore
import HimawariDesign
import SwiftUI

struct GlassPanel<Content: View>: View {
    let radius: CGFloat
    let content: Content

    init(radius: CGFloat, @ViewBuilder content: () -> Content) {
        self.radius = radius
        self.content = content()
    }

    var body: some View {
        content
            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
            .hmRaised(RoundedRectangle(cornerRadius: radius, style: .continuous), fill: Color.hmGlass, shadow: DesignTokens.Shadows.liftBig)
            .overlay(RoundedRectangle(cornerRadius: radius, style: .continuous).strokeBorder(Color.hmGlassLine))
    }
}

struct ContextChipView: View {
    let piece: ContextPiece
    let remove: () -> Void

    var body: some View {
        HStack(spacing: DesignTokens.Mac.statusBadgeGap) {
            if let icon = Self.icon(for: piece) {
                InstalledAppIcon(bundleId: piece.bundleId, fallback: icon, size: DesignTokens.Mac.chipIcon)
                    .foregroundStyle(Color.hmMuted)
            }
            Text(piece.name)
                .hmType(DesignTokens.TypeScale.macChip)
                .foregroundStyle(Color.hmText)
                .lineLimit(1)
                .truncationMode(.middle)
            Button(action: remove) {
                Icon(.x, size: DesignTokens.Mac.chipClose).foregroundStyle(Color.hmMuted)
            }
            .buttonStyle(.pressable)
            .accessibilityLabel(Text(L.format("input.remove", piece.name)))
        }
        .padding(.leading, DesignTokens.Mac.chipPaddingLeading)
        .padding(.trailing, DesignTokens.Mac.chipPaddingTrailing)
        .frame(height: DesignTokens.Mac.chipHeight)
        .background(Capsule().fill(Color.hmFill))
    }

    static func icon(for piece: ContextPiece) -> IconName? {
        switch piece.source {
        case .frontApp: .appWindow
        case .selection: nil
        case .document, .droppedFile: .fileText
        }
    }
}

struct InstalledAppIcon: View {
    let bundleId: String?
    let fallback: IconName
    let size: CGFloat

    var body: some View {
        if let app = bundleId.flatMap({ NSWorkspace.shared.urlForApplication(withBundleIdentifier: $0) }) {
            Image(nsImage: NSWorkspace.shared.icon(forFile: app.path))
                .resizable()
                .scaledToFit()
                .frame(width: size, height: size)
                .accessibilityHidden(true)
        } else {
            Icon(fallback, size: size)
        }
    }
}

struct SunflowerBadge: View {
    let size: CGFloat

    var body: some View {
        SunflowerMark()
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }
}
#endif
