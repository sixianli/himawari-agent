import Foundation
import Testing
@testable import HimawariChat

struct TranscriptStackTests {
    private func stack(_ heights: [(String, CGFloat)]) -> TranscriptStack {
        var stack = TranscriptStack()
        stack.arrange(heights.map(\.0), width: 400)
        for (id, height) in heights { _ = stack.measured(height, of: id, visibleTop: 0) }
        stack.arrange(heights.map(\.0), width: 400)
        return stack
    }

    private func touchesNothing(_ stack: TranscriptStack) -> Bool {
        zip(stack.frames, stack.frames.dropFirst()).allSatisfy { $0.maxY == $1.minY }
    }

    @Test func aRowThatGrowsPushesTheRowsBelowDownAndNeverReachesUp() {
        var stack = stack([("news", 800), ("photo", 200), ("answer", 60)])
        let above = Array(stack.frames.prefix(2))
        for height in stride(from: CGFloat(60), through: 640, by: 20) {
            _ = stack.measured(height, of: "answer", visibleTop: 500)
            stack.arrange(stack.order, width: 400)
            #expect(Array(stack.frames.prefix(2)) == above)
            #expect(stack.frames[2] == CGRect(x: 0, y: 1000, width: 400, height: height))
        }
        #expect(stack.contentHeight == 1640)
    }

    @Test func theAnswerThatTakesTheProcessRowsPlaceDoesNotInheritItsHeight() {
        var stack = stack([("q", 60), ("process:r", 36)])
        stack.arrange(["q", "streaming"], width: 400)
        #expect(stack.differs(36, from: "streaming"))
        _ = stack.measured(300, of: "streaming", visibleTop: 0)
        stack.arrange(["q", "streaming"], width: 400)
        #expect(stack.frames.map(\.height) == [60, 300])
    }

    @Test func aLongAnswerThatFinishesKeepsItsRoomSoTheListIsNotPulledAwayFromTheReader() {
        var stack = stack([("q", 60), ("streaming", 2600)])
        let reading = HeldRow(id: "answer", top: stack.frames[1].minY - 2100)
        stack.handOver(["streaming": "answer"])
        stack.arrange(["q", "answer"], width: 400)
        #expect(stack.contentHeight == 2660)
        #expect(stack.offset(holding: reading) == 2100)
        #expect(stack.differs(2600, from: "answer"))
        #expect(stack.measured(2620, of: "answer", visibleTop: 2100) == 20)
        stack.handOver(["streaming": "answer"])
        #expect(stack.height(of: "answer") == 2620)
    }

    @Test func anyMixOfComingGoingAndGrowingLeavesRowsStackedOneUnderTheOther() {
        var random = SystemRandomNumberGenerator()
        var stack = TranscriptStack()
        var order: [String] = []
        for step in 0..<500 {
            if order.isEmpty || Int.random(in: 0..<3, using: &random) == 0 { order.append("row-\(step)") }
            if order.count > 12 { order.remove(at: Int.random(in: 0..<order.count, using: &random)) }
            stack.arrange(order, width: 400)
            let row = order.randomElement(using: &random)!
            let height = CGFloat.random(in: 0...900, using: &random)
            _ = stack.measured(height, of: row, visibleTop: 300)
            stack.arrange(order, width: 400)
            #expect(touchesNothing(stack))
            #expect(stack.height(of: row) == max(1, height))
            #expect(stack.indices(in: CGRect(x: 0, y: 0, width: 400, height: stack.contentHeight)) == 0..<order.count)
        }
    }

    @Test func rowsFirstMeasuredAboveTheReaderMoveTheListWithThemAndRowsBelowDoNot() {
        var stack = TranscriptStack()
        stack.arrange(["old", "reading", "new"], width: 400)
        #expect(stack.measured(300, of: "old", visibleTop: 80) == 220)
        stack.arrange(stack.order, width: 400)
        #expect(stack.measured(500, of: "new", visibleTop: 300) == 0)
        #expect(stack.measured(200, of: "reading", visibleTop: 300) == 0)
    }

    @Test func anAnswerGrowingUnderTheReadersEyesDoesNotMoveTheList() {
        var stack = stack([("q", 60), ("streaming", 900)])
        #expect(stack.measured(1000, of: "streaming", visibleTop: 400) == 0)
    }

    @Test func onlyTheRowsInViewAreAskedFor() {
        let stack = stack([("a", 100), ("b", 100), ("c", 100)])
        #expect(stack.indices(in: CGRect(x: 0, y: 100, width: 400, height: 100)) == 1..<2)
        #expect(stack.indices(in: CGRect(x: 0, y: -500, width: 400, height: 100)) == 0..<0)
        #expect(stack.indices(in: CGRect(x: 0, y: 900, width: 400, height: 100)).isEmpty)
    }

    @Test func aNewWidthMeansEveryRowIsMeasuredAgain() {
        var stack = stack([("a", 100)])
        #expect(!stack.differs(100.2, from: "a"))
        stack.arrange(["a"], width: 700)
        #expect(stack.differs(100, from: "a"))
        #expect(stack.height(of: "a") == 100)
    }

    @Test func whatAnotherRowDrewInTheSameCellNeverChangesThisRowsHeight() {
        let stack = stack([("answer", 640), ("question", 60)])
        #expect(stack.correction(for: "question", drawn: DrawnRow(id: "answer", height: 640)) == nil)
        #expect(stack.correction(for: "question", drawn: nil) == nil)
    }

    @Test func aRowGetsTheHeightItDrewOnlyWhenThatIsNotTheHeightItHas() {
        let stack = stack([("answer", 284)])
        #expect(stack.correction(for: "answer", drawn: DrawnRow(id: "answer", height: 284)) == nil)
        #expect(stack.correction(for: "answer", drawn: DrawnRow(id: "answer", height: 284.3)) == nil)
        #expect(stack.correction(for: "answer", drawn: DrawnRow(id: "answer", height: 624)) == 624)
    }

    @Test func aRowThatDrawsExactlyTheHeightItWasGuessedAtIsNotCorrected() {
        var stack = TranscriptStack()
        stack.arrange(["question"], width: 390)
        #expect(stack.correction(for: "question", drawn: DrawnRow(id: "question", height: TranscriptStack.guess)) == nil)
        #expect(stack.correction(for: "question", drawn: DrawnRow(id: "question", height: TranscriptStack.guess + 20)) == TranscriptStack.guess + 20)
    }

    @Test func drawnHeightsLandOnWholePixels() {
        #expect(CGFloat(56.0).roundedUp(to: 3) == 56)
        #expect(abs(CGFloat(56.1).roundedUp(to: 3) - 56 - CGFloat(1) / 3) < 0.0001)
        #expect(CGFloat(56.1).roundedUp(to: 0) == 56.1)
    }

    @Test func olderRowsArrivingAboveLeaveTheRowBeingReadWhereItWas() {
        var stack = stack([("reading", 300), ("next", 500)])
        let held = HeldRow(id: "reading", top: stack.frames[0].minY - 40)
        #expect(stack.offset(holding: held) == 40)
        stack.arrange((0..<64).map { "old-\($0)" } + ["reading", "next"], width: 400)
        #expect(stack.offset(holding: held) == 64 * TranscriptStack.guess + 40)
        #expect(stack.offset(holding: HeldRow(id: "gone", top: 0)) == nil)
    }
}
