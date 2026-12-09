import Testing
@testable import HimawariChat

struct ComposerTrailingTests {
    @Test func aDraftWhileAnsweringShowsStopBesideSendSoTypingNeverHidesStop() {
        #expect(ComposerTrailing.choose(hasContent: true, stoppable: true, sending: false) == .stopAndSend)
    }

    @Test func textOrAttachmentsShowSendWhenNothingCanBeStoppedOrWhileUploading() {
        #expect(ComposerTrailing.choose(hasContent: true, stoppable: false, sending: false) == .send)
        #expect(ComposerTrailing.choose(hasContent: true, stoppable: true, sending: true) == .send)
    }

    @Test func emptyComposerShowsStopWhileAnsweringElseNothing() {
        #expect(ComposerTrailing.choose(hasContent: false, stoppable: true, sending: false) == .stop)
        #expect(ComposerTrailing.choose(hasContent: false, stoppable: false, sending: false) == .idle)
    }
}
