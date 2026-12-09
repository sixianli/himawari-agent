import SwiftUI

public struct GlassMark: View {
    private let side: CGFloat
    private let mark: CGFloat
    private let motion: SunflowerMark.Motion
    private let seeds: Int?

    public init(side: CGFloat, mark: CGFloat, motion: SunflowerMark.Motion = .still, seeds: Int? = nil) {
        self.side = side
        self.mark = mark
        self.motion = motion
        self.seeds = seeds
    }

    public var body: some View {
        SunflowerMark(motion: motion, seeds: seeds, finish: .beads)
            .frame(width: mark, height: mark)
            .frame(width: side, height: side)
            .hmRaised(Circle(), fill: .ultraThinMaterial, shadow: DesignTokens.Shadows.puck)
            .overlay(Circle().strokeBorder(Color.hmGlassLine, lineWidth: DesignTokens.Chat.puckLine))
    }
}
