import Foundation
import Testing
@testable import HimawariCore

@Suite struct BubbleLayoutTests {
    private let start = Date(timeIntervalSince1970: 1_800_000_000)
    private var utc: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        return calendar
    }

    private func message(_ id: String, _ speaker: BubbleSpeaker, minute: Double) -> BubbleEntry {
        BubbleEntry(id: id, speaker: speaker, at: start.addingTimeInterval(minute * 60))
    }

    @Test func aNewDayShowsItsTimeEvenWhenTheMessagesAreMinutesApart() throws {
        let midnight = try #require(utc.date(from: DateComponents(year: 2026, month: 12, day: 28)))
        func at(_ id: String, _ minutes: Double) -> BubbleEntry {
            BubbleEntry(id: id, speaker: .owner, at: midnight.addingTimeInterval(minutes * 60))
        }
        let placed = BubbleLayout.place([at("q1", -10), at("q2", -1), at("q3", 0), at("q4", 5), at("q5", -2)], calendar: utc)
        #expect(placed["q1"]?.timeAbove != nil)
        #expect(placed["q2"]?.timeAbove == nil)
        #expect(placed["q3"]?.timeAbove == midnight)
        #expect(placed["q4"]?.timeAbove == nil)
        #expect(placed["q5"]?.timeAbove != nil)
    }

    @Test func bubblesInARunSitCloseAndANewSpeakerStartsFurtherDown() {
        let placed = BubbleLayout.place([
            message("q1", .owner, minute: 0),
            message("q2", .owner, minute: 1),
            .step(id: "s1"),
            message("a1", .her, minute: 2),
            message("a2", .her, minute: 3),
            message("q3", .owner, minute: 4),
        ])
        #expect(placed["q1"]?.gapAbove == BubbleGap.none)
        #expect(placed["q2"]?.gapAbove == .inGroup)
        #expect(placed["s1"]?.gapAbove == .newSpeaker)
        #expect(placed["a1"]?.gapAbove == .aroundStep)
        #expect(placed["a2"]?.gapAbove == .inGroup)
        #expect(placed["q3"]?.gapAbove == .newSpeaker)
    }

    @Test("ADR 0418") func aReceiptBringsItsOwnRoomSoNothingAroundItAddsMore() {
        let placed = BubbleLayout.place([
            message("q1", .owner, minute: 0),
            .receipt(id: "receipt:q1"),
            .step(id: "s1"),
            message("q2", .owner, minute: 1),
            .receipt(id: "receipt:q2"),
            message("a2", .her, minute: 2),
            message("q3", .owner, minute: 40),
        ])
        #expect(placed["receipt:q1"]?.gapAbove == BubbleGap.none)
        #expect(placed["s1"]?.gapAbove == BubbleGap.none)
        #expect(placed["q2"]?.gapAbove == .newSpeaker)
        #expect(placed["a2"]?.gapAbove == BubbleGap.none)
        #expect(placed["q3"]?.gapAbove == .newSpeaker)
    }

    @Test func aTimeLineGoesRightAboveAMessageSentFifteenMinutesOrMoreLaterAndNotAboveTheProgressBeforeIt() {
        let placed = BubbleLayout.place([
            message("q1", .owner, minute: 0),
            message("a1", .her, minute: 1),
            message("q2", .owner, minute: 16),
            .step(id: "s2"),
            message("a2", .her, minute: 32),
        ])
        #expect(placed["q2"]?.timeAbove == start.addingTimeInterval(16 * 60))
        #expect(placed["s2"]?.timeAbove == nil)
        #expect(placed["a2"]?.timeAbove == start.addingTimeInterval(32 * 60))
        #expect(placed["a1"]?.timeAbove == nil)
    }

    @Test func onlyTheFirstMessageOfMessagesLessThanFifteenMinutesApartGetsATimeLine() {
        let placed = BubbleLayout.place([
            message("q1", .owner, minute: 0),
            message("a1", .her, minute: 14.9),
            message("q2", .owner, minute: 29),
        ], calendar: utc)
        #expect(placed["q1"]?.timeAbove == start)
        #expect(placed["q1"]?.gapAbove == BubbleGap.none)
        #expect(placed["a1"]?.timeAbove == nil)
        #expect(placed["q2"]?.timeAbove == nil)
    }

    @Test func progressAndItsCardStayWithTheQuestionAboveWhenTheNextQuestionStartsATimeLine() {
        let placed = BubbleLayout.place([
            message("q1", .owner, minute: 0),
            .step(id: "s1"),
            .card(id: "c1", ofStep: "s1"),
            message("q2", .owner, minute: 26),
        ], calendar: utc)
        #expect(placed["s1"]?.timeAbove == nil)
        #expect(placed["c1"]?.timeAbove == nil)
        #expect(placed["c1"]?.gapAbove == .underItsStep)
        #expect(placed["q2"]?.timeAbove == start.addingTimeInterval(26 * 60))
        #expect(placed["q2"]?.gapAbove == .newSpeaker)
    }

    @Test func theNextQuestionStandsAsFarFromTheProgressAboveItAsThatProgressFromItsOwnQuestion() {
        let placed = BubbleLayout.place([
            message("q1", .owner, minute: 0),
            .step(id: "s1"),
            message("q2", .owner, minute: 1),
            .step(id: "s2"),
            message("a2", .her, minute: 2),
        ], calendar: utc)
        #expect(placed["s1"]?.gapAbove == .newSpeaker)
        #expect(placed["q2"]?.gapAbove == .newSpeaker)
        #expect(placed["a2"]?.gapAbove == .aroundStep)
    }

    @Test func aNewDayStartsATimeLineEvenWithinFifteenMinutes() {
        var calendar = utc
        calendar.timeZone = TimeZone(identifier: "Asia/Tokyo") ?? .gmt
        let beforeMidnight = calendar.date(from: DateComponents(year: 2026, month: 12, day: 3, hour: 23, minute: 55)) ?? start
        let placed = BubbleLayout.place([
            BubbleEntry(id: "q1", speaker: .owner, at: beforeMidnight),
            BubbleEntry(id: "a1", speaker: .her, at: beforeMidnight.addingTimeInterval(4 * 60)),
            BubbleEntry(id: "q2", speaker: .owner, at: beforeMidnight.addingTimeInterval(6 * 60)),
        ], calendar: calendar)
        #expect(placed["a1"]?.timeAbove == nil)
        #expect(placed["q2"]?.timeAbove == beforeMidnight.addingTimeInterval(6 * 60))
    }

    @Test func aTimeLineSplitsARun() {
        let placed = BubbleLayout.place([
            message("q1", .owner, minute: 0),
            message("q2", .owner, minute: 30),
        ])
        #expect(placed["q2"]?.gapAbove == .newSpeaker)
    }

    @Test func messagesWithoutATimeStillJoinTheRun() {
        let placed = BubbleLayout.place([
            message("q1", .owner, minute: 0),
            BubbleEntry(id: "queued", speaker: .owner, at: nil),
        ])
        #expect(placed["queued"]?.gapAbove == .inGroup)
    }

    @Test func aCardKeepsItsOwnGapUnderItsStepWhoeverSpokeLastAndTheUsualGapElsewhere() {
        for speaker in [BubbleSpeaker.owner, .her] {
            let placed = BubbleLayout.place([
                BubbleEntry(id: "said", speaker: speaker, at: nil),
                .step(id: "process:run"),
                .card(id: "approvals:run", ofStep: "process:run"),
            ])
            #expect(placed["approvals:run"]?.gapAbove == .underItsStep)
        }
        let apart = BubbleLayout.place([BubbleEntry(id: "said", speaker: .her, at: nil), .card(id: "approvals:run", ofStep: "process:run")])
        #expect(apart["approvals:run"]?.gapAbove == .aroundStep)
    }
}
