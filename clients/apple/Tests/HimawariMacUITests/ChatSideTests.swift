#if os(macOS)
@testable import HimawariChat
import Testing

@MainActor
@Suite struct ChatSideTests {
    private let steps = ChatSide.Page.steps(ShownSteps(id: "m2", runId: "run-1"))

    @Test func aPageThatIsGoneCannotPutAwayTheOneOpenedAfterIt() {
        let side = ChatSide()
        side.open(steps)
        side.open(.background)
        side.putAway(steps.id)
        #expect(side.page == .background)
        side.close()
        side.open(steps)
        side.putAway(nil)
        #expect(side.page == steps)
    }

    @Test func thePageOnShowIsPutAwayWhenItsColumnIsPulledShut() {
        let side = ChatSide()
        side.open(steps)
        side.putAway(steps.id)
        #expect(!side.isOpen)
    }
}
#endif
