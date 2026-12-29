import SwiftUI

public struct DashedOptionStyle: ButtonStyle {
    @Environment(\.colorSchemeContrast) private var contrast

    public init() {}

    public func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: DesignTokens.Options.radius, style: .circular)
        let dashes = StrokeStyle(
            lineWidth: DesignTokens.Options.lineWidth,
            dash: [DesignTokens.Options.dash, DesignTokens.Options.dash]
        )
        configuration.label
            .padding(.horizontal, DesignTokens.Options.labelInsetX)
            .padding(.vertical, DesignTokens.Options.labelInsetY)
            .frame(minHeight: DesignTokens.Options.height)
            .background(configuration.isPressed ? Color.hmFill : Color.clear, in: shape)
            .overlay(shape.strokeBorder(contrast == .increased ? Color.hmMuted : Color.hmOptionLine, style: dashes))
            .contentShape(shape)
    }
}
