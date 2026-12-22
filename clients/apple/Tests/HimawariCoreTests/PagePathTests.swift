import Testing
@testable import HimawariCore

@Suite struct PagePathTests {
    @Test func closesThePageThatAsked() {
        var path = ["timers", "timer-1"]
        path.leave("timer-1")
        #expect(path == ["timers"])
    }

    @Test func aPageAlreadySwipedAwayClosesNothingElse() {
        var path = ["timers"]
        path.leave("timer-1")
        #expect(path == ["timers"])
        var root: [String] = []
        root.leave("timer-1")
        #expect(root == [])
    }

    @Test func aFinishedAddOpensTheNewPageOnlyWhileItsFormIsStillOnTop() {
        var open = ["apps", "add"]
        open.replace("add", with: "app:Notion")
        #expect(open == ["apps", "app:Notion"])
        var left = ["apps"]
        left.replace("add", with: "app:Notion")
        #expect(left == ["apps"])
    }
}
