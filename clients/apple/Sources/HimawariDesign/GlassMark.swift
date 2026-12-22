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
        SunflowerMark(motion: motion, seeds: seeds)
            .frame(width: mark, height: mark)
            .frame(width: side, height: side)
            .hmRaised(Circle(), fill: .ultraThinMaterial, shadow: DesignTokens.Shadows.puck)
            .overlay(Circle().strokeBorder(Color.hmGlassLine, lineWidth: DesignTokens.Chat.puckLine))
    }
}

#if os(iOS) || os(macOS)
public struct GlassAvatar: View {
    private let side: CGFloat
    private let mood: AvatarMood
    private let cargo: AvatarCargo

    public init(side: CGFloat, mood: AvatarMood, cargo: AvatarCargo = .pollen) {
        self.side = side
        self.mood = mood
        self.cargo = cargo
    }

    public var body: some View {
        AvatarView(mood: mood, cargo: cargo, side: side)
            .frame(width: side, height: side)
            .clipShape(Circle())
            .hmRaised(Circle(), fill: .ultraThinMaterial, shadow: DesignTokens.Shadows.puck)
            .overlay(Circle().strokeBorder(Color.hmGlassLine, lineWidth: DesignTokens.Chat.puckLine))
    }
}
#endif
