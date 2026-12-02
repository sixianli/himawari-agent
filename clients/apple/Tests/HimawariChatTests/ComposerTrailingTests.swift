import Testing
@testable import HimawariChat

struct ComposerTrailingTests {
    @Test func textOrAttachmentsAlwaysShowSendEvenWhileUploadingOrAnswering() {
        #expect(ComposerTrailing.choose(hasContent: true, stoppable: false) == .send)
        #expect(ComposerTrailing.choose(hasContent: true, stoppable: true) == .send)
    }

    @Test func emptyComposerShowsStopWhileAnsweringElseNothing() {
        #expect(ComposerTrailing.choose(hasContent: false, stoppable: true) == .stop)
        #expect(ComposerTrailing.choose(hasContent: false, stoppable: false) == .idle)
    }
}
