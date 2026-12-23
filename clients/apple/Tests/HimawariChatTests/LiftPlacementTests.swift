import CoreGraphics
import Testing
@testable import HimawariChat

struct LiftPlacementTests {
    let room = CGRect(x: 0, y: 59, width: 402, height: 781)
    let menu: CGFloat = 34 + 3 * 44

    @Test func aShortMessageStaysWhereItIsWithTheMenuRightBelowIt() {
        let bubble = CGRect(x: 16, y: 300, width: 200, height: 60)
        let place = LiftPlacement.place(bubble: bubble, pressedY: 20, menuHeight: menu, room: room, gap: 12, margin: 16)
        #expect(place == LiftPlacement(bubbleTop: 300, visibleHeight: 60, menuTop: 372, scrollStart: 0))
    }

    @Test func aShortMessageNearTheBottomMovesUpJustEnoughForItsMenu() {
        let bubble = CGRect(x: 186, y: 760, width: 200, height: 60)
        let place = LiftPlacement.place(bubble: bubble, pressedY: 20, menuHeight: menu, room: room, gap: 12, margin: 16)
        #expect(place.visibleHeight == 60)
        #expect(place.menuTop + menu == room.maxY - 16)
        #expect(place.bubbleTop < bubble.minY)
    }

    @Test func aMessageTallerThanTheScreenScrollsAboveAMenuPinnedAtTheBottomStartingAtThePressedPart() {
        let bubble = CGRect(x: 16, y: -900, width: 360, height: 2400)
        let place = LiftPlacement.place(bubble: bubble, pressedY: 1200, menuHeight: menu, room: room, gap: 12, margin: 16)
        let visible = room.height - 32 - 12 - menu
        #expect(place.bubbleTop == room.minY + 16)
        #expect(place.visibleHeight == visible)
        #expect(place.menuTop + menu == room.maxY - 16)
        #expect(place.scrollStart == 1200 - visible / 3)
    }

    @Test func pressingNearTheEndOfALongMessageNeverScrollsPastItsEnd() {
        let bubble = CGRect(x: 16, y: -900, width: 360, height: 2400)
        let place = LiftPlacement.place(bubble: bubble, pressedY: 2390, menuHeight: menu, room: room, gap: 12, margin: 16)
        #expect(place.scrollStart == 2400 - place.visibleHeight)
    }

    @Test func theMenuLinesUpWithTheSideTheMessageIsOnAndStaysOnScreen() {
        let mine = CGRect(x: 236, y: 300, width: 150, height: 44)
        let hers = CGRect(x: 16, y: 300, width: 100, height: 44)
        let narrow = CGRect(x: 300, y: 300, width: 60, height: 44)
        let mineLeft: CGFloat = 386 - 250
        let hersLeft: CGFloat = 16
        let pushedLeft: CGFloat = 402 - 16 - 250
        #expect(LiftPlacement.menuLeft(bubble: mine, trailing: true, menuWidth: 250, room: room, margin: 16) == mineLeft)
        #expect(LiftPlacement.menuLeft(bubble: hers, trailing: false, menuWidth: 250, room: room, margin: 16) == hersLeft)
        #expect(LiftPlacement.menuLeft(bubble: narrow, trailing: false, menuWidth: 250, room: room, margin: 16) == pushedLeft)
    }

    @Test func theLiftedMessageStartsExactlyWhereItWasOnScreen() {
        let low = CGRect(x: 186, y: 760, width: 200, height: 60)
        let moved = LiftPlacement.place(bubble: low, pressedY: 20, menuHeight: menu, room: room, gap: 12, margin: 16)
        #expect(moved.startTop(of: low) == low.minY)
        let tall = CGRect(x: 16, y: -900, width: 360, height: 2400)
        let scrolled = LiftPlacement.place(bubble: tall, pressedY: 1200, menuHeight: menu, room: room, gap: 12, margin: 16)
        #expect(scrolled.startTop(of: tall) == tall.minY + scrolled.scrollStart)
    }

    @Test func aPressedMessageShrinksByTheSameFewPointsHoweverLongItIs() {
        let short = CGSize(width: 200, height: 60)
        let tall = CGSize(width: 360, height: 2400)
        #expect(abs(short.width - short.width * LiftPress.scale(of: short, shrink: 8) - 8) < 0.001)
        #expect(abs(tall.height - tall.height * LiftPress.scale(of: tall, shrink: 8) - 8) < 0.001)
        #expect(LiftPress.scale(of: .zero, shrink: 8) == 1)
    }

    @Test func aFingerInTheMarginNextToAMessageIsNotOnIt() {
        let bubble = CGRect(x: 16, y: 300, width: 370, height: 200)
        #expect(LiftPress.isBeside(bubble, CGPoint(x: 394, y: 400)))
        #expect(LiftPress.isBeside(bubble, CGPoint(x: 8, y: 400)))
        #expect(!LiftPress.isBeside(bubble, CGPoint(x: 380, y: 400)))
        #expect(!LiftPress.isBeside(bubble, CGPoint(x: 20, y: 304)))
    }
}
