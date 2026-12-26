#if os(macOS)
import CoreGraphics
import HimawariDesign
@testable import HimawariMacUI
import Testing

@Suite struct MacColumnsTests {
    private let allThree = DesignTokens.Mac.chatMinWidth + DesignTokens.Mac.inspectorWidth + DesignTokens.Mac.sidebarWidth
    private let narrowest = DesignTokens.Mac.windowMinWidth

    private func columns(at width: CGFloat, inspector: Bool = true) -> MacColumns {
        var columns = MacColumns()
        columns.show(.chat, inspectorOpen: inspector)
        columns.resize(to: width)
        return columns
    }

    @Test func theUsualWindowHasRoomForAllThree() {
        let columns = columns(at: DesignTokens.Mac.windowWidth)
        #expect(columns.showsSidebar)
        #expect(columns.showsInspector)
    }

    @Test func aNarrowingWindowPutsTheInspectorAwayFirstAndTheSidebarAfterIt() {
        var columns = columns(at: DesignTokens.Mac.windowWidth)
        columns.resize(to: allThree - 1)
        #expect(!columns.showsInspector)
        #expect(columns.showsSidebar)
        columns.resize(to: DesignTokens.Mac.chatMinWidth + DesignTokens.Mac.sidebarWidth - 1)
        #expect(!columns.showsInspector)
        #expect(!columns.showsSidebar)
    }

    @Test func aWideningWindowBringsBothBack() {
        var columns = columns(at: narrowest)
        columns.resize(to: DesignTokens.Mac.windowWidth)
        #expect(columns.showsSidebar)
        #expect(columns.showsInspector)
    }

    @Test func openingTheInspectorWithoutRoomForThreeTradesTheSidebarForIt() {
        var columns = columns(at: allThree - 1, inspector: false)
        #expect(columns.showsSidebar)
        columns.openInspector()
        #expect(columns.showsInspector)
        #expect(!columns.showsSidebar)
        columns.show(.chat, inspectorOpen: false)
        #expect(columns.showsSidebar)
    }

    @Test func aListWithItsDetailHidesTheSidebarInTheNarrowestWindowUntilTheOwnerAsksForIt() {
        var columns = MacColumns()
        columns.show(.listAndDetail, inspectorOpen: false)
        columns.resize(to: narrowest)
        #expect(!columns.showsSidebar)
        columns.setSidebar(shown: true)
        #expect(columns.showsSidebar)
        columns.resize(to: narrowest - 1)
        #expect(!columns.showsSidebar)
    }

    @Test func askingForTheSidebarNextToAnOpenInspectorTradesItBack() {
        var columns = columns(at: allThree - 1, inspector: false)
        columns.openInspector()
        columns.setSidebar(shown: true)
        #expect(columns.showsSidebar)
        #expect(!columns.showsInspector)
    }

    @Test func aSidebarTheOwnerClosedStaysClosed() {
        var columns = columns(at: DesignTokens.Mac.windowWidth, inspector: false)
        columns.setSidebar(shown: false)
        columns.resize(to: DesignTokens.Mac.windowWidth * 2)
        #expect(!columns.showsSidebar)
        columns.setSidebar(shown: true)
        #expect(columns.showsSidebar)
    }
}
#endif
