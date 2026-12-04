import HimawariDesign
import SwiftUI

struct LaunchCover: View {
    let chatReady: Bool
    let finished: () -> Void
    @State private var stage = Stage.waiting
    @State private var ready = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    enum Stage {
        case waiting
        case landing
        case leaving
    }

    var body: some View {
        GeometryReader { geometry in
            let insets = geometry.safeAreaInsets
            let landed = stage != .waiting && ready
            let side = landed ? DesignTokens.Chat.puckSize : DesignTokens.Chat.launchSize
            let screenMiddle = (geometry.size.height + insets.top + insets.bottom) / 2 - insets.top
            let puckMiddle = DesignTokens.Chat.puckTop + DesignTokens.Chat.puckSize / 2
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
        .onChange(of: chatReady, initial: true) { _, now in ready = now }
        .task { await run() }
    }

    private func run() async {
        let started = Date()
        try? await Task.sleep(for: .seconds(Double(DesignTokens.Chat.launchDwell)))
        while !ready, Date().timeIntervalSince(started) < Double(DesignTokens.Chat.launchLongestWait) {
            try? await Task.sleep(for: .milliseconds(50))
        }
        let fade = Double(DesignTokens.Chat.launchFadeSeconds)
        if !reduceMotion {
            let move = Double(DesignTokens.Chat.launchSeconds)
            withAnimation(.smooth(duration: move)) { stage = .landing }
            try? await Task.sleep(for: .seconds(move))
        }
        withAnimation(.easeOut(duration: fade)) { stage = .leaving }
        try? await Task.sleep(for: .seconds(fade))
        finished()
    }
}
