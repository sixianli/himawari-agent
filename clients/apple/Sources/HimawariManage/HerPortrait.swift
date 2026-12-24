import HimawariDesign
import SwiftUI

struct HerPortrait: View {
    let mood: @MainActor () -> AvatarMood
    @PuckSide(HerLayout.portraitSide) private var side: CGFloat

    var body: some View {
        let mood = mood()
        VStack(spacing: HerLayout.portraitGap) {
            #if os(iOS) || os(macOS)
            GlassAvatar(side: side, mood: mood)
            #endif
            Text(M.herPage)
                .font(.title2.bold())
                .foregroundStyle(Color.hmText)
                .accessibilityAddTraits(.isHeader)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("her.portrait.\(mood.rawValue)")
        .listRowBackground(Color.clear)
        .listRowInsets(EdgeInsets())
        .listRowSeparator(.hidden)
    }
}
