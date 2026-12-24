import Foundation
@testable import HimawariCore
import Testing

struct HandTrialTests {
    private static let pageWidth = 393.0
    private static let scale = 721.0 / 393
    private static let pageTop = 108.0

    private struct Drawing {
        let width = 721
        let height = 1560
        var rgba = [UInt8](repeating: 255, count: 721 * 1560 * 4)

        mutating func fill(x: Double, y: Double, side: Double, _ color: (UInt8, UInt8, UInt8)) {
            let across = Int((x * scale).rounded())..<Int(((x + side) * scale).rounded())
            let down = Int((pageTop + y * scale).rounded())..<Int((pageTop + (y + side) * scale).rounded())
            for row in down {
                for column in across {
                    let index = (row * width + column) * 4
                    (rgba[index], rgba[index + 1], rgba[index + 2]) = color
                }
            }
        }

        var pixels: HandTrialPixels { HandTrialPixels(width: width, height: height, rgba: rgba) }
    }

    private static func draw(mark: Int, target: HandTrialPoint?) -> Drawing {
        var drawing = Drawing()
        let inset = HandTrialLayout.anchorInset
        let size = HandTrialLayout.anchorSize
        drawing.fill(x: inset, y: inset, side: size, (0, 255, 255))
        drawing.fill(x: pageWidth - inset - size, y: inset, side: size, (255, 255, 0))
        for (index, dark) in HandTrialLayout.cells(for: mark).enumerated() where dark {
            let half = HandTrialLayout.cellSize / 2
            drawing.fill(x: HandTrialLayout.cellCentre(index, pageWidth: pageWidth) - half, y: HandTrialLayout.anchorCentre - half, side: half * 2, (0, 0, 0))
        }
        if let target {
            let half = HandTrialLayout.targetSize / 2
            drawing.fill(x: target.x - half, y: target.y - half, side: half * 2, (255, 0, 255))
        }
        return drawing
    }

    @Test func readsTheMarkAndTheTargetFromAPicture() throws {
        for mark in [0, 1, 37, 63] {
            let target = HandTrialPoint(x: 300, y: 512)
            let sight = try #require(HandTrialSight.read(Self.draw(mark: mark, target: target).pixels, pageWidth: Self.pageWidth))
            #expect(sight.mark == mark)
            let seen = try #require(sight.target)
            #expect(seen.distance(to: HandTrialPoint(x: 300 * Self.scale, y: Self.pageTop + 512 * Self.scale)) < 2)
            #expect(sight.onPicture(target).distance(to: seen) < 3)
        }
    }

    @Test func seesNothingWhereThereIsNothing() throws {
        #expect(HandTrialSight.read(Drawing().pixels, pageWidth: Self.pageWidth) == nil)
        let sight = try #require(HandTrialSight.read(Self.draw(mark: 5, target: nil).pixels, pageWidth: Self.pageWidth))
        #expect(sight.target == nil)
    }

    @Test func aHalfChangedMarkIsNotRead() {
        var drawing = Self.draw(mark: 5, target: nil)
        let half = HandTrialLayout.cellSize / 2
        drawing.fill(x: HandTrialLayout.cellCentre(1, pageWidth: Self.pageWidth) - half, y: HandTrialLayout.anchorCentre - half, side: half * 2, (0, 0, 0))
        #expect(HandTrialSight.read(drawing.pixels, pageWidth: Self.pageWidth) == nil)
    }

    private struct Mouse {
        let gain: Double
        let lostAtStart: Double
        func land(_ walk: HandTrialWalk) -> HandTrialPoint {
            func far(_ reports: Int) -> Double { reports == 0 ? 0 : max(0, Double(reports) * gain - lostAtStart) }
            return HandTrialPoint(x: 721 - far(walk.left), y: far(walk.down))
        }
    }

    @Test func learnsHowFarTheMouseGoes() {
        for mouse in [Mouse(gain: 7.3, lostAtStart: 11), Mouse(gain: 14.9, lostAtStart: 4), Mouse(gain: 10, lostAtStart: 0)] {
            let first = HandTrialWalk(left: 0, down: 32)
            var pointer = HandTrialPointer(firstWalk: first, landed: mouse.land(first), pictureWidth: 721)
            for spot in HandTrialPointer.calibrationSpots {
                let walk = pointer.walk(to: HandTrialPoint(x: spot.x * 721, y: 108 + spot.y * 1400))
                pointer.landed(mouse.land(walk), after: walk)
            }
            #expect(pointer.worstError < 1)
            for goal in [HandTrialPoint(x: 60, y: 300), HandTrialPoint(x: 640, y: 1400), HandTrialPoint(x: 360, y: 800)] {
                #expect(mouse.land(pointer.walk(to: goal)).distance(to: goal) <= mouse.gain * 0.75)
            }
        }
    }

    @Test func changesTheStepOnlyWhenItIsTooCoarseOrTooFine() {
        let walk = HandTrialWalk(left: 0, down: 10)
        #expect(HandTrialPointer.betterStep(than: 8, landed: HandTrialPoint(x: 700, y: 100), after: walk) == nil)
        #expect(HandTrialPointer.betterStep(than: 8, landed: HandTrialPoint(x: 700, y: 400), after: walk) == 2)
        #expect(HandTrialPointer.betterStep(than: 8, landed: HandTrialPoint(x: 700, y: 20), after: walk) == 40)
    }

    private static func click(_ landing: HandTrialLedger.Landing = .onTarget, old: Bool = false, toServer: TimeInterval? = 1) -> HandTrialLedger.Click {
        HandTrialLedger.Click(landing: landing, usedOldPicture: old, toServer: toServer, moving: 3, offBy: 2)
    }

    private static func ledger(_ clicks: [HandTrialLedger.Click], pastes: [HandTrialLedger.Pasting]) -> HandTrialLedger {
        var ledger = HandTrialLedger(startedAt: Date(timeIntervalSince1970: 0), pasteGoal: 10)
        clicks.forEach { ledger.clicked($0) }
        pastes.forEach { ledger.pasted($0) }
        return ledger
    }

    private static let good = [HandTrialLedger.Click](repeating: click(), count: 29)
    private static let pasted = [HandTrialLedger.Pasting](repeating: .same, count: 10)

    @Test func passesWithTwentyNineOfThirty() {
        #expect(Self.ledger(Self.good + [Self.click(.offTarget)], pastes: Self.pasted).verdict == true)
    }

    @Test func eachLineFailsOnItsOwn() {
        let twoMisses = Array(Self.good.dropLast()) + [Self.click(.offTarget), Self.click(.notFelt)]
        #expect(Self.ledger(twoMisses, pastes: Self.pasted).passed(.hits) == false)
        #expect(Self.ledger(Self.good + [Self.click(toServer: 4.01)], pastes: Self.pasted).passed(.speed) == false)
        #expect(Self.ledger(Self.good + [Self.click(toServer: nil)], pastes: Self.pasted).passed(.speed) == false)
        #expect(Self.ledger(Self.good + [Self.click(old: true)], pastes: Self.pasted).passed(.oldPictures) == false)
        #expect(Self.ledger(Self.good + [Self.click()], pastes: Self.pasted.dropLast() + [.nothing]).passed(.pasting) == false)
        #expect(Self.ledger(Self.good + [Self.click(toServer: 4)], pastes: Self.pasted).verdict == true)
    }

    @Test func stoppingEarlyIsNeverAPass() {
        #expect(Self.ledger(Self.good, pastes: Self.pasted).verdict == nil)
        #expect(Self.ledger(Self.good + [Self.click()], pastes: Array(Self.pasted.dropLast())).verdict == nil)
        #expect(Self.ledger([], pastes: []).verdict == nil)
    }

    @Test func readsARequestThatArrivesInPieces() {
        let whole = Data("POST /a/note HTTP/1.1\r\nHost: x\r\ncontent-length: 6\r\n\r\n你好".utf8)
        for cut in 0..<whole.count { #expect(HandTrialRequest.read(whole.prefix(cut)) == .needsMore) }
        #expect(HandTrialRequest.read(whole) == .whole(HandTrialRequest(method: "POST", path: "/a/note", body: Data("你好".utf8))))
        #expect(HandTrialRequest.read(Data("GET / HTTP/1.1\r\nContent-Length: -1\r\n\r\n".utf8)) == .refused)
        #expect(HandTrialRequest.read(Data(repeating: 65, count: 70_000)) == .refused)
    }

    @Test func understandsOnlyItsOwnNotes() {
        #expect(HandTrialNote(Data(#"{"kind":"ready","x":393,"y":700}"#.utf8)) == .ready(width: 393, height: 700))
        #expect(HandTrialNote(Data(#"{"kind":"touched","mark":3,"x":1.5,"y":2}"#.utf8)) == .touched(mark: 3, at: HandTrialPoint(x: 1.5, y: 2)))
        #expect(HandTrialNote(Data(#"{"kind":"pasted","mark":3,"text":"好"}"#.utf8)) == .pasted(mark: 3, text: "好"))
        #expect(HandTrialNote(Data(#"{"kind":"touched","mark":3}"#.utf8)) == nil)
        #expect(HandTrialNote(Data("x".utf8)) == nil)
    }

    @Test func spreadsTheTargetsOverThePage() {
        var random = SystemRandomNumberGenerator()
        let targets = HandTrialPage.targets(width: 393, height: 700, count: 30, using: &random)
        #expect(targets.count == 30)
        #expect(targets.allSatisfy { (34...359).contains($0.x) && (100...666).contains($0.y) })
        #expect(targets.contains { $0.x < 120 } && targets.contains { $0.x > 270 } && targets.contains { $0.y > 550 })
    }
}
