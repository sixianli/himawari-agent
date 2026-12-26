#if os(macOS)
import CoreGraphics
import HimawariDesign

struct MacColumns: Equatable {
    enum Content {
        case chat
        case listAndDetail

        var minWidth: CGFloat {
            switch self {
            case .chat: DesignTokens.Mac.chatMinWidth
            case .listAndDetail: DesignTokens.Mac.listAndDetailMinWidth
            }
        }
    }

    private(set) var width = DesignTokens.Mac.windowWidth
    private(set) var content = Content.chat
    private(set) var inspectorOpen = false
    private var wantsSidebar = true
    private var keepsSidebar = false
    private var prefersInspector = false

    var showsSidebar: Bool {
        guard wantsSidebar else { return false }
        if keepsSidebar { return true }
        if showsInspector { return width >= threeColumns }
        return width >= content.minWidth + DesignTokens.Mac.sidebarWidth
    }

    var showsInspector: Bool {
        guard inspectorOpen else { return false }
        if prefersInspector { return true }
        return width >= (wantsSidebar ? threeColumns : content.minWidth + DesignTokens.Mac.inspectorWidth)
    }

    private var threeColumns: CGFloat {
        content.minWidth + DesignTokens.Mac.inspectorWidth + DesignTokens.Mac.sidebarWidth
    }

    mutating func resize(to width: CGFloat) {
        if width < self.width {
            keepsSidebar = false
            if width < content.minWidth + DesignTokens.Mac.inspectorWidth { prefersInspector = false }
        }
        if width >= threeColumns { prefersInspector = false }
        self.width = width
    }

    mutating func show(_ content: Content, inspectorOpen: Bool) {
        self.content = content
        self.inspectorOpen = inspectorOpen
        if !inspectorOpen { prefersInspector = false }
    }

    mutating func openInspector() {
        inspectorOpen = true
        keepsSidebar = false
        prefersInspector = width < threeColumns
    }

    mutating func setSidebar(shown: Bool) {
        guard shown != showsSidebar else { return }
        wantsSidebar = shown
        guard shown else { return }
        prefersInspector = false
        keepsSidebar = !showsSidebar
    }
}
#endif
