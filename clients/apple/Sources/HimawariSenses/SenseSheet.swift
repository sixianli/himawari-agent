import HimawariDesign
import SwiftUI

struct SenseSheet<Content: View>: View {
    let title: String
    let back: () -> Void
    let content: Content

    init(title: String, back: @escaping () -> Void, @ViewBuilder content: () -> Content) {
        self.title = title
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
    }
}
