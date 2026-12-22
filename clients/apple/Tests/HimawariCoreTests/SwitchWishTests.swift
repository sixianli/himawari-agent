import HimawariCore
import Testing

@Suite struct SwitchWishTests {
    @Test func theSwitchShowsWhatWasTappedWhileTheServerHasNotAnswered() {
        var wish = SwitchWish()
        #expect(wish.shown(actual: false) == false)
        let sent = wish.ask(true)
        #expect(sent)
        #expect(wish.shown(actual: false))
        #expect(wish.waiting)
    }

    @Test func aFailedChangeGoesBackToWhatIsTrue() {
        var wish = SwitchWish()
        _ = wish.ask(true)
        wish.settle()
        #expect(wish.shown(actual: false) == false)
        #expect(!wish.waiting)
    }

    @Test func aSecondTapWhileWaitingIsNotSentToTheServer() {
        var wish = SwitchWish()
        let first = wish.ask(true)
        let second = wish.ask(false)
        #expect(first)
        #expect(!second)
        #expect(wish.shown(actual: false))
    }
}
