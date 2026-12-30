import HimawariDesign
import Testing
@testable import HimawariChat

struct ComposerButtonsTests {
    @Test func theMicrophoneIsThereOnlyWhileThereIsNothingToSend() {
        let empty = ComposerButtons(hasContent: false, answering: false)
        #expect(empty.microphone)
        #expect(empty.primary == nil)
        let written = ComposerButtons(hasContent: true, answering: false)
        #expect(!written.microphone)
        #expect(written.primary == .send)
        #expect(ComposerButtons(hasContent: false, answering: false) == empty)
    }

    @Test func stopIsThereForAsLongAsItWorksWhateverIsTyped() {
        let empty = ComposerButtons(hasContent: false, answering: true)
        #expect(empty.primary == .stop)
        #expect(!empty.stopBeside)
        let written = ComposerButtons(hasContent: true, answering: true)
        #expect(written.primary == .send)
        #expect(written.stopBeside)
        #expect(!ComposerButtons(hasContent: true, answering: false).stopBeside)
    }

    @Test func dictatingOffersDiscardFinishAndSendAndHidesTheRest() {
        for answering in [false, true] {
            let silent = ComposerButtons(hasContent: false, answering: answering, dictating: true)
            #expect(silent.leading == .discard)
            #expect(silent.finish)
            #expect(silent.primary == nil)
            #expect(!silent.microphone && !silent.stopBeside)
            #expect(ComposerButtons(hasContent: true, answering: answering, dictating: true).primary == .send)
        }
        #expect(ComposerButtons(hasContent: true, answering: false).leading == .add)
        #expect(!ComposerButtons(hasContent: true, answering: false).finish)
    }

    @Test func theWaveTakesTheEmptyInputsLastPlaceOnlyWhenTheServerOffersCalls() {
        #expect(ComposerButtons(hasContent: false, answering: false, talks: false).primary == nil)
        let offered = ComposerButtons(hasContent: false, answering: false, talks: true)
        #expect(offered.primary == .talk)
        #expect(offered.microphone)
        #expect(ComposerButtons(hasContent: true, answering: false, talks: true).primary == .send)
        #expect(ComposerButtons(hasContent: false, answering: true, talks: true).primary == .stop)
        #expect(ComposerButtons(hasContent: false, answering: false, dictating: true, talks: true).primary == nil)
    }

    @Test func typingDuringACallNeverOffersASecondMicrophoneAndCanAlwaysGoBackOrStop() {
        for answering in [false, true] {
            let empty = ComposerButtons(hasContent: false, answering: answering, talks: true, inCall: true)
            #expect(!empty.microphone)
            #expect(empty.primary == .talk)
            #expect(empty.stopBeside == answering)
            let written = ComposerButtons(hasContent: true, answering: answering, talks: true, inCall: true)
            #expect(!written.microphone)
            #expect(written.primary == .send)
        }
    }
}

struct ComposerMetricsTests {
    @Test func onTheMacTheUsualRowIsTheHeightOfAMacTextFieldAndThePicturesKeepTheirSize() {
        let usual = ComposerMetrics(textScale: 1)
        #expect((36...40).contains(usual.row))
        #expect(usual.target == usual.row)
        #expect(usual.target >= DesignTokens.Size.minTapTarget)
        #expect(usual.tile == DesignTokens.Chat.inputTile)
    }

    @Test func largerTextGrowsTheButtonsUpToTheirLimitAndTheyNeverShrinkBelowTheTouchSize() {
        for scale in [0.8, 1, 1.3, 2, 3.2] {
            let metrics = ComposerMetrics(textScale: scale)
            #expect(metrics.target >= DesignTokens.Size.minTapTarget)
            #expect(metrics.dot <= DesignTokens.Chat.inputDotMax)
            #expect(metrics.row >= metrics.line)
        }
        #expect(ComposerMetrics(textScale: 3.2).dot == DesignTokens.Chat.inputDotMax)
        #expect(ComposerMetrics(textScale: 1.3).dot > ComposerMetrics(textScale: 1).dot)
    }
}
