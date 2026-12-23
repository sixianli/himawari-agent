import Testing
@testable import HimawariChat

struct ThreadViewersTests {
    @Test func closingTheQuickInputLeavesTheChatWatchingItsThread() {
        var viewers = ThreadViewers()
        viewers.look(at: "thread-main", .chat)
        viewers.look(at: "thread-main", .quickInput)
        viewers.leave(.quickInput)
        #expect(viewers.shown == "thread-main")
        viewers.leave(.chat)
        #expect(viewers.shown == nil)
    }

    @Test func whoeverLookedLastDecidesWhichThreadIsShown() {
        var viewers = ThreadViewers()
        viewers.look(at: "thread-a", .chat)
        viewers.look(at: "thread-b", .quickInput)
        #expect(viewers.shown == "thread-b")
        viewers.look(at: "thread-c", .chat)
        #expect(viewers.shown == "thread-c")
    }

    @Test func leavingWithoutHavingLookedChangesNothing() {
        var viewers = ThreadViewers()
        viewers.look(at: "thread-a", .chat)
        viewers.leave(.quickInput)
        #expect(viewers.shown == "thread-a")
    }
}
