#if os(macOS)
import AppKit
import SwiftUI

struct SteadyScroll<Content: View>: View {
    private let content: Content

    init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    var body: some View {
        GeometryReader { window in
            ScrollView {
                content
                    .frame(width: max(0, window.size.width - Self.scrollerRoom(NSScroller.preferredScrollerStyle)))
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    static func scrollerRoom(_ style: NSScroller.Style) -> CGFloat {
        style == .legacy ? NSScroller.scrollerWidth(for: .regular, scrollerStyle: .legacy) : 0
    }
}
#endif
