import HimawariDesign
import SwiftUI

struct LaunchCover: View {
    let chatReady: Bool
    let finished: () -> Void
    @State private var stage = Stage.waiting
    @State private var ready = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @PuckSide(DesignTokens.Chat.puckRestSize, upTo: DesignTokens.Chat.puckRestLargestSize) private var puckSide: CGFloat

    enum Stage {
        case waiting
        case landing
        case leaving
    }

    var body: some View {
        GeometryReader { geometry in
            let insets = geometry.safeAreaInsets
            let landed = stage != .waiting && ready
            let side = landed ? puckSide : DesignTokens.Chat.launchSize
            let screenMiddle = (geometry.size.height + insets.top + insets.bottom) / 2 - insets.top
            let puckMiddle = DesignTokens.Chat.puckTop + puckSide / 2
            ZStack {
                Color.hmBackground
                    .ignoresSafeArea()
                    .opacity(stage == .waiting ? 1 : 0)
                GlassMark(
                    side: side,
                    mark: side * DesignTokens.Chat.puckMark / DesignTokens.Chat.puckSize,
                    seeds: Int(DesignTokens.Chat.puckSeeds)
                )
                .position(x: geometry.size.width / 2, y: landed ? puckMiddle : screenMiddle)
                .opacity(stage == .leaving || (stage == .landing && !ready) ? 0 : 1)
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .onChange(of: chatReady, initial: true) { _, now in
            withAnimation(.smooth(duration: Double(DesignTokens.Chat.launchSeconds))) { ready = now }
        }
        .task { await run() }
    }

    private func run() async {
        for step in LaunchTimeline.steps(reduceMotion: reduceMotion) {
            withAnimation(step.animation) { stage = step.stage }
            try? await Task.sleep(for: .seconds(step.lasts))
        }
        finished()
    }
}

enum LaunchTimeline {
    struct Step: Equatable {
        let stage: LaunchCover.Stage
        let lasts: Double
        let animation: Animation
    }

    static func steps(reduceMotion: Bool) -> [Step] {
        let move = Double(DesignTokens.Chat.launchSeconds)
        let fade = Double(DesignTokens.Chat.launchFadeSeconds)
        let leave = Step(stage: .leaving, lasts: fade, animation: .easeOut(duration: fade))
        return reduceMotion ? [leave] : [Step(stage: .landing, lasts: move, animation: .smooth(duration: move)), leave]
    }
}
