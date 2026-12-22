import HimawariDesign
import SwiftUI

struct SenseSheet<Content: View>: View {
    let title: String
    let closes: Bool
    let back: () -> Void
    let content: Content

    init(title: String, closes: Bool = false, back: @escaping () -> Void, @ViewBuilder content: () -> Content) {
        self.title = title
        self.closes = closes
        self.back = back
        self.content = content()
    }

    var body: some View {
        content
            .padding(.horizontal, DesignTokens.Size.sheetPaddingHorizontal)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            .pageBackground()
            .navigationTitle(title)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                if closes {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(L.text("senses.close"), systemImage: "xmark", action: back)
                    }
                }
            }
    }
}
