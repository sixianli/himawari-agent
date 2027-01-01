import HimawariCore
import HimawariDesign
import SwiftUI

struct HerPortrait: View {
    let mood: @MainActor () -> AvatarMood
    @PuckSide(HerLayout.portraitSide) private var side: CGFloat
    @Environment(\.looks) private var given
    @State private var choosing = false

    private var looks: Looks { given ?? .shared }

    var body: some View {
        let mood = mood()
        VStack(spacing: HerLayout.portraitGap) {
            #if os(iOS) || os(macOS)
            if (looks.listed?.looks.count ?? 0) > 1 {
                Button { choosing = true } label: {
                    avatar(mood).overlay(alignment: .bottomTrailing) { pencil }
                }
                .buttonStyle(.pressable)
                .accessibilityLabel(Text(HerEntry.look.title))
                .accessibilityIdentifier("her.look")
                .sheet(isPresented: $choosing) {
                    LookSheet(looks: looks) { choosing = false }
                }
            } else {
                avatar(mood)
            }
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

    #if os(iOS) || os(macOS)
    private func avatar(_ mood: AvatarMood) -> some View {
        GlassAvatar(side: side, mood: mood)
    }

    private var pencil: some View {
        Icon(HerEntry.look.icon, size: LookLayout.pencilIcon)
            .foregroundStyle(Color.hmOnText)
            .frame(width: LookLayout.pencilSide, height: LookLayout.pencilSide)
            .background(Color.hmText, in: Circle())
            .padding(LookLayout.pencilRim)
            .background(Color.hmPage, in: Circle())
            .offset(x: LookLayout.pencilRim * 2, y: LookLayout.pencilRim)
    }
    #endif
}
