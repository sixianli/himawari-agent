import Foundation
import HimawariCore
import HimawariDesign
import Observation

struct TranscriptJump: Equatable {
    let rowId: String
    let nonce: Int
    let widens: Bool
    var words: PickedWords?
}

struct FinishedAnswer: Equatable {
    let messageId: String
    let runId: String
    let question: String

    var rowId: String { ChatRow.id(ofMessage: messageId) }
}

enum AnswerSpot: Equatable {
    case above
    case onScreen
    case below

    static func of(top: CGFloat, height: CGFloat, shownFrom first: CGFloat, to last: CGFloat) -> AnswerSpot {
        let seen = min(top + height, last) - max(top, first)
        if seen >= min(height, DesignTokens.Size.minTapTarget) { return .onScreen }
        return top < first ? .above : .below
    }
}

@MainActor
@Observable
final class TranscriptState {
    var bottomInset: CGFloat = 0
    var pillsHeight: CGFloat = DesignTokens.Avatar.backgroundPillHeight
    var sightBottom: CGFloat = 0
    var sightOpen = false
    var farFromLatest = false
    var nearLatest = true
    var pictureOpen = false
    var closedBrowsers: Set<String> = []
    var openedOnPhone: [String: URL] = [:]
    var flashing: String?
    var pointed: PickedWords?
    var selecting: String?
    private(set) var expected: [String] = []
    private(set) var unseen: [FinishedAnswer] = []
    private(set) var unseenSpot: AnswerSpot?
    var picking: RoundPicking?
    var deleted: DeletedRounds?
    var puttingBack = false
    private(set) var width: CGFloat = 0
    private(set) var tallest: CGFloat = 1000
    private(set) var steps = 0
    private(set) var reach = 0
    private(set) var jump: TranscriptJump?
    private(set) var latestJumps = 0
    @ObservationIgnored private(set) var latestCollapses = false

    var watched: String? { unseen.last?.rowId }

    var answerOffScreen: (answer: FinishedAnswer, spot: AnswerSpot)? {
        guard let answer = unseen.last, let spot = unseenSpot, spot != .onScreen else { return nil }
        return (answer, spot)
    }

    func expect(_ runIds: [String]) {
        if !runIds.isEmpty { expected += runIds }
    }

    func finished(_ answers: [FinishedAnswer]) {
        guard !answers.isEmpty else { return }
        expected.removeAll { runId in answers.contains { $0.runId == runId } }
        unseen = unseen.filter { !answers.contains($0) } + answers
        unseenSpot = nil
    }

    func found(_ rowId: String, _ spot: AnswerSpot) {
        guard watched == rowId else { return }
        if spot == .onScreen {
            unseen.removeLast()
            unseenSpot = nil
        } else if unseenSpot != spot {
            unseenSpot = spot
        }
    }

    func fit(_ size: CGSize) {
        if size.width != width {
            width = size.width
            tallest = size.height
        } else if size.height > tallest {
            tallest = size.height
        }
    }

    func window(minRowHeight: CGFloat) -> TranscriptWindow {
        TranscriptWindow(screenHeight: tallest, minRowHeight: minRowHeight, steps: steps, reach: reach)
    }

    func showMore(than window: TranscriptWindow) {
        steps = window.stepsForMore
    }

    func showOnlyTheLatest() {
        if steps != 0 { steps = 0 }
        if reach != 0 { reach = 0 }
    }

    func goToLatest() {
        latestCollapses = steps > 0 || reach > 0
        latestJumps += 1
    }

    func jump(to messageId: String, words: PickedWords? = nil, rowsFromEnd: Int) {
        let widens = rowsFromEnd > reach
        if widens { reach = rowsFromEnd }
        jump = TranscriptJump(rowId: ChatRow.id(ofMessage: messageId), nonce: (jump?.nonce ?? 0) + 1, widens: widens, words: words)
        flashing = messageId
        pointed = words
    }
}
