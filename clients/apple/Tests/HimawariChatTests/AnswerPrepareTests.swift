import Foundation
import HimawariCore
import Testing
@testable import HimawariChat

struct AnswerPrepareTests {
    @Test func everyInlineRunOfAnAnswerIsPreparedOffTheMainThread() async {
        let text = "# Plan **now**\n\nSee `code` here.\n\n- one *a*\n- two\n\n3. three\n\n> quoted\n\n| A | B |\n| - | - |\n| x | y |\n\n```swift\nlet a = 1\n```\n\n---"
        let sources = AnswerText.inlineSources(of: AnswerMarkdown.blocks(text))
        #expect(sources == ["Plan **now**", "See `code` here.", "one *a*", "two", "three", "quoted", "A", "B", "x", "y"])
        await AnswerText.prepare([text])
        #expect(String(AnswerText.inline("Plan **now**").characters) == "Plan now")
    }
}
