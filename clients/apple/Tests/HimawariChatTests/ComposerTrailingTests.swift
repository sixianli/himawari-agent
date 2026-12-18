import Testing
@testable import HimawariChat

struct ComposerTrailingTests {
    @Test func aDraftWhileAnsweringShowsStopBesideSendSoTypingNeverHidesStop() {
        #expect(ComposerTrailing.choose(hasContent: true, answering: true) == .stopAndSend)
    }

    @Test func textOrAttachmentsShowSendWhenNothingIsBeingAnswered() {
        #expect(ComposerTrailing.choose(hasContent: true, answering: false) == .send)
    }

    @Test func emptyComposerShowsStopWhileAnsweringElseNothing() {
        #expect(ComposerTrailing.choose(hasContent: false, answering: true) == .stop)
        #expect(ComposerTrailing.choose(hasContent: false, answering: false) == .idle)
    }

    @Test func theSendCircleTurnsIntoStopInPlace() {
        #expect(ComposerTrailing.send.primaryStops == false)
        #expect(ComposerTrailing.stop.primaryStops)
        #expect(ComposerTrailing.stopAndSend.primaryStops == false)
    }
}
