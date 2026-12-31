#if os(macOS)
import HimawariDesign
import SwiftUI

struct ChatTitleBar: ViewModifier {
    let isShown: Bool

    func body(content: Content) -> some View {
        content
            .toolbarBackgroundVisibility(isShown ? .hidden : .automatic, for: .windowToolbar)
            .overlay {
                if isShown {
                    GeometryReader { chat in
                        VStack(spacing: 0) {
                            Color.hmBackground
                            Divider()
                        }
                        .frame(height: chat.safeAreaInsets.top)
                        .offset(y: -chat.safeAreaInsets.top)
                    }
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
                }
            }
    }
}
#endif
