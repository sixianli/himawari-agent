import Foundation
@testable import HimawariCore
import HimawariDesign
import Testing
@testable import HimawariChat

struct ProcessProgressTests {
    private let start = Date(timeIntervalSinceReferenceDate: 800_000_000)

    @Test func aShortAnswerShowsNoClockAndNoSize() {
        #expect(ProcessProgress.meta(writtenBytes: nil, since: start, now: start.addingTimeInterval(9)) == nil)
        #expect(ProcessProgress.meta(writtenBytes: 0, since: nil, now: start) == nil)
    }

    @Test func theClockAppearsAfterTenSecondsFromWhenTheRoundStarted() {
        #expect(ProcessProgress.meta(writtenBytes: nil, since: start, now: start.addingTimeInterval(10)) == "0:10")
        #expect(ProcessProgress.meta(writtenBytes: nil, since: start, now: start.addingTimeInterval(83)) == "1:23")
        #expect(ProcessProgress.clock(3725) == "1:02:05")
    }

    @Test func theSizeWrittenGrowsWithTheBytesAndNamesItsUnit() throws {
        #expect(ProcessProgress.size(1) == "1 KB")
        #expect(ProcessProgress.size(12_800) == "13 KB")
        #expect(ProcessProgress.size(1_300_000) == "1.2 MB")
        let meta = try #require(ProcessProgress.meta(writtenBytes: 12_800, since: start, now: start.addingTimeInterval(41)))
        #expect(meta.contains("13 KB"))
        #expect(meta.hasSuffix(" · 0:41"))
    }

    @Test func theTimeFollowsTheWordsAndNeverStartsALineWithoutItsDot() {
        #expect(ProcessProgress.ending(nil) == "")
        #expect(ProcessProgress.ending("13 KB · 0:41") == " ·\u{00A0}13 KB ·\u{00A0}0:41")
    }

    private func step(place: BrowserPlace?, ownTitle: String? = nil, title: String = "登上账号") -> ProcessStep {
        ProcessStep(id: "s", title: title, icon: .point, phase: .started, startedAt: start, endedAt: start, place: place, titleOnOwnerMac: ownTitle)
    }

    @Test func aStepOnTheOwnersMacSaysWhereAndAnyOtherStepKeepsItsWords() {
        #expect(step(place: .ownerMac).said == L.format("process.onOwnerMac", "登上账号"))
        #expect(step(place: .ownerMac).said != "登上账号")
        #expect(step(place: .ownerMac, ownTitle: "在你 Mac 上打开 a.jp").said == "在你 Mac 上打开 a.jp")
        #expect(step(place: .ownComputer, ownTitle: "在你 Mac 上打开 a.jp").said == "登上账号")
        #expect(step(place: nil).said == "登上账号")
        #expect(step(place: .ownerMac, title: "").said == "")
    }

    @Test func whereTheStepIsNeverBreaksInTheMiddle() {
        #expect("在你 Mac 上".keptOnOneLine == "\u{2060}在\u{2060}你\u{00A0}Mac\u{00A0}\u{2060}上")
        #expect("on your Mac".keptOnOneLine == "on\u{00A0}your\u{00A0}Mac")
        let place = L.format("process.onOwnerMac", "")
        let whole = "登上账号\(place)".placeOnOneLine
        #expect(whole == "登上账号 ·\u{00A0}\(place.dropFirst(3).keptOnOneLine)")
        #expect(whole.placeOnOneLine == whole)
        #expect("查周五早上的新干线".placeOnOneLine == "查周五早上的新干线")
    }

    @Test func onlyTheLineThatStartsWaitingOrFailsCallsTheOwner() {
        let working = ProcessLine.working(ProcessLine.Doing(activity: .step, text: "查路线", startedAt: start))
        let failed = ProcessLine.failed(RunFailure(reasonCode: "PI_MODEL_ERROR", triedAgain: false))
        #expect(ProcessRowView.haptic(from: working, to: .waiting) == .approvalNeeded)
        #expect(ProcessRowView.haptic(from: working, to: failed) == .taskFailed)
        for (old, new) in [(ProcessLine.waiting, ProcessLine.waiting), (.waiting, working), (.queued, working), (working, .done), (working, .stopped), (failed, failed)] {
            #expect(ProcessRowView.haptic(from: old, to: new) == nil)
        }
    }

    private func doing(_ activity: ProcessLine.Doing.Activity, _ text: String? = nil, icon: String = "", again: Bool = false) -> ProcessLine.Doing {
        ProcessLine.Doing(activity: activity, text: text, icon: icon, startedAt: start, again: again)
    }

    @Test func withoutAnythingRealToSayTheLineHasNoWords() {
        for activity in [ProcessLine.Doing.Activity.preparing, .thinking, .answering, .step] {
            #expect(ProcessRowView.text(of: doing(activity)) == nil)
            #expect(ProcessRowView.text(of: doing(activity, "")) == nil)
        }
    }

    @Test func theLastStepKeepsItsWordsAndIconWithoutAClockWhileTheModelIsAskedAgain() {
        for activity in [ProcessLine.Doing.Activity.preparing, .thinking, .answering] {
            let kept = doing(activity, "查周五早上的新干线", icon: "train")
            #expect(ProcessRowView.text(of: kept) == "查周五早上的新干线")
            #expect(ProcessRowView.icon(of: kept) == ProcessRowView.icon(.chosen("train")))
            #expect(ProcessRowView.since(kept) == nil)
        }
        #expect(ProcessRowView.since(doing(.step, "查周五早上的新干线", icon: "train")) == start)
    }

    @Test func aThoughtTurnsAndAStuckRoundStandsStillAndBothSayForHowLong() {
        let thought = doing(.thinking, "在比较三条去京都的路线")
        #expect(ProcessRowView.icon(of: thought) == .thinking)
        #expect(ProcessRowView.motion(of: thought) == .spinning)
        #expect(ProcessRowView.since(thought) == start)
        let stuck = doing(.stalled, "模型还没回应")
        #expect(ProcessRowView.icon(of: stuck) == .alertCircle)
        #expect(ProcessRowView.motion(of: stuck) == .still)
        #expect(ProcessRowView.since(stuck) == start)
    }

    @Test func theLineIsWrittenInTheSystemFootnoteStyle() {
        #if os(iOS)
        #expect(ProcessRowText.type.size == 13)
        #expect(ProcessRowText.type.textStyle == .footnote)
        #else
        #expect(ProcessRowText.type.size == DesignTokens.TypeScale.secondary.size)
        #endif
    }

    @Test func aStepSaysItIsBeingTriedAgainAndAnUnknownFailureStillGivesAReason() {
        #expect(ProcessRowView.text(of: doing(.step, "打开 a.jp")) == "打开 a.jp")
        #expect(ProcessRowView.text(of: doing(.step, "打开 a.jp", again: true)) == L.format("process.again", "打开 a.jp"))
        #expect(ProcessRowView.failedText(RunFailure(reasonCode: "SOMETHING_NEW", triedAgain: false), hasSteps: true) == L.format("process.failedBecause", L.text("process.failure.OTHER")))
        #expect(ProcessRowView.failedText(RunFailure(reasonCode: "PI_MODEL_ERROR", triedAgain: true), hasSteps: true) == L.format("process.failedRetried", L.text("process.failure.PI_MODEL_ERROR")))
        #expect(ProcessRowView.failedText(RunFailure(reasonCode: RunFailure.unconfirmedCode, triedAgain: false), hasSteps: false) == L.text("process.unconfirmed"))
    }
}
