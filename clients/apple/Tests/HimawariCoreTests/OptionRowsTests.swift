import CoreGraphics
import Testing
@testable import HimawariCore

struct OptionRowsTests {
    private func rows(_ widths: [CGFloat], in width: CGFloat, height: CGFloat = 44) -> (frames: [CGRect], height: CGFloat) {
        OptionRows.place(widths.map { CGSize(width: $0, height: height) }, in: width, gap: 8)
    }

    @Test func optionsThatFitShareOneRow() {
        let placed = rows([120, 100, 80], in: 361)
        #expect(placed.frames.map(\.minY) == [0, 0, 0])
        #expect(placed.frames.map(\.minX) == [0, 128, 236])
        #expect(placed.height == 44)
    }

    @Test func anOptionThatDoesNotFitStartsTheNextRow() {
        let placed = rows([200, 200, 80], in: 361)
        #expect(placed.frames.map(\.minY) == [0, 52, 52])
        #expect(placed.frames.map(\.minX) == [0, 0, 208])
        #expect(placed.height == 96)
    }

    @Test func aLongOptionHasARowToItself() {
        let placed = rows([361, 60, 60], in: 361)
        #expect(placed.frames.map(\.minY) == [0, 52, 52])
    }

    @Test func optionsNeverOverlapOrLeaveTheWidth() {
        for count in 1...9 {
            let widths = (0..<count).map { CGFloat(50 + $0 * 37 % 311) }
            let frames = rows(widths, in: 361).frames
            #expect(frames.allSatisfy { $0.maxX <= 361 })
            for (index, frame) in frames.enumerated() {
                #expect(frames.dropFirst(index + 1).allSatisfy { !$0.intersects(frame) })
            }
        }
    }

    @Test func noOptionsTakeNoRoom() {
        #expect(rows([], in: 361).height == 0)
    }
}
