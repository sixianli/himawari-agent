import SwiftUI

public struct UploadRing: View {
    private let fraction: Double

    public init(fraction: Double) {
        self.fraction = fraction
    }

    public var body: some View {
        ZStack {
            Color.black.opacity(DesignTokens.Chat.uploadVeilOpacity)
            ZStack {
                Circle()
                    .stroke(Color.white.opacity(DesignTokens.Chat.uploadTrackOpacity), lineWidth: DesignTokens.Chat.uploadRingStroke)
                Circle()
                    .trim(from: 0, to: fraction)
                    .stroke(Color.white, style: StrokeStyle(lineWidth: DesignTokens.Chat.uploadRingStroke, lineCap: .round))
                    .rotationEffect(.degrees(-90))
            }
            .frame(width: DesignTokens.Chat.uploadRingSize, height: DesignTokens.Chat.uploadRingSize)
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}
