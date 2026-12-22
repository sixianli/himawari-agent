import Foundation
import Testing
@testable import HimawariChat

@MainActor
struct TranscriptWindowTests {
    private func window(height: CGFloat = 800, steps: Int = 0, reach: Int = 0) -> TranscriptWindow {
        TranscriptWindow(screenHeight: height, minRowHeight: 40, steps: steps, reach: reach)
    }

    @Test func aLongConversationStartsWithTheNewestScreensAndGrowsByOneStepEachTime() {
        #expect(window().rowLimit == 60)
        #expect(window(steps: 2).rowLimit == 180)
        #expect(window(steps: window().stepsForMore).rowLimit == 120)
    }

    @Test func theWindowScalesWithTheScreenNotAFixedCount() {
        #expect(window(height: 1600).rowsPerStep == window(height: 400).rowsPerStep * 4)
        #expect(window(height: 0).rowLimit == 1)
    }

    @Test func reachingAFarMessageShowsItWithRoomAboveItInsteadOfTheWholeHistory() {
        let far = window(reach: 500)
        #expect(far.rowLimit == 560)
        #expect(window(steps: far.stepsForMore, reach: 500).rowLimit > 560)
        #expect(window(steps: 9, reach: 5).rowLimit == 600)
    }

    @Test func theKeyboardShrinkingTheChatDoesNotChangeWhichRowsAreDrawnButTurningThePhoneDoes() {
        let state = TranscriptState()
        state.fit(CGSize(width: 390, height: 800))
        let upright = state.window(minRowHeight: 40)
        for height in stride(from: CGFloat(800), through: 460, by: -20) { state.fit(CGSize(width: 390, height: height)) }
        #expect(state.window(minRowHeight: 40) == upright)
        state.fit(CGSize(width: 800, height: 390))
        #expect(state.window(minRowHeight: 40).rowLimit < upright.rowLimit)
        #expect(state.width == 800)
    }

    @Test func jumpingToAMessageWidensOnceMarksItAndGoingToTheLatestNarrowsAgain() {
        let state = TranscriptState()
        state.jump(to: "q1", rowsFromEnd: 300)
        #expect(state.jump == TranscriptJump(rowId: "message:q1", nonce: 1, widens: true))
        #expect(state.flashing == "q1")
        #expect(state.window(minRowHeight: 40).rowLimit > 300)
        state.jump(to: "q1", rowsFromEnd: 300)
        #expect(state.jump == TranscriptJump(rowId: "message:q1", nonce: 2, widens: false))
        state.goToLatest()
        #expect(state.latestCollapses)
        state.showOnlyTheLatest()
        #expect(state.window(minRowHeight: 40).rowLimit == TranscriptWindow(screenHeight: state.tallest, minRowHeight: 40).rowLimit)
        state.goToLatest()
        #expect(!state.latestCollapses)
        #expect(state.latestJumps == 2)
    }
}
