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

    private func asked(_ id: String, minute: Double) -> BubbleEntry {
        BubbleEntry(id: id, speaker: .owner, at: start.addingTimeInterval(minute * 60), matter: .about(id))
    }

    private func answer(_ id: String, to question: String, minute: Double) -> BubbleEntry {
        BubbleEntry(id: id, speaker: .her, at: start.addingTimeInterval(minute * 60), matter: .about(question), staysWithItsQuestion: true)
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

    @Test("ADR 0430") func howFarApartTwoRowsStandDependsOnWhetherTheyAreAboutTheSameThing() {
        let placed = BubbleLayout.place([
            asked("where", minute: 0),
            .line(id: "receipt", matter: .about("where")),
            .line(id: "step", matter: .about("where")),
            answer("a1", to: "where", minute: 1),
            answer("a1b", to: "where", minute: 1),
            asked("health", minute: 1),
            answer("a2", to: "health", minute: 2),
        ], calendar: utc)
        #expect(placed["where"]?.gapAbove == BubbleGap.none)
        #expect(placed["receipt"]?.gapAbove == .sameMatter)
        #expect(placed["step"]?.gapAbove == .sameMatter)
        #expect(placed["a1"]?.gapAbove == .answer)
        #expect(placed["a1b"]?.gapAbove == .sameMatter)
        #expect(placed["health"]?.gapAbove == .newMatter)
        #expect(placed["a2"]?.gapAbove == .answer)
    }

    @Test("ADR 0430") func twoAnswersInARowToDifferentQuestionsNeverTouch() {
        let placed = BubbleLayout.place([
            answer("a1", to: "q1", minute: 0),
            answer("a2", to: "q2", minute: 0),
            asked("q3", minute: 1),
            asked("q4", minute: 1),
        ], calendar: utc)
        #expect(placed["a2"]?.gapAbove == .newMatter)
        #expect(placed["q3"]?.gapAbove == .newMatter)
        #expect(placed["q4"]?.gapAbove == .newMatter)
    }

    @Test func aRowThatNamesNoMatterBelongsToWhatIsAboveIt() {
        let placed = BubbleLayout.place([
            asked("spoken", minute: 0),
            BubbleEntry(id: "reply", speaker: .her, at: nil),
            .line(id: "card"),
        ], calendar: utc)
        #expect(placed["reply"]?.gapAbove == .answer)
        #expect(placed["card"]?.gapAbove == .sameMatter)
    }

    @Test func wordsAddedToAJobStandCloseToTheWordsThatAskedForIt() {
        let more = BubbleEntry(id: "more", speaker: .owner, at: start.addingTimeInterval(60), matter: .about("trip"))
        let placed = BubbleLayout.place([asked("trip", minute: 0), more], calendar: utc)
        #expect(placed["more"]?.gapAbove == .sameMatter)
    }

    @Test func aTimeLineStartsANewMatterFifteenMinutesOrMoreAfterTheLastWords() {
        let placed = BubbleLayout.place([
            asked("q1", minute: 0),
            answer("a1", to: "q1", minute: 14.9),
            asked("q2", minute: 29),
            asked("q3", minute: 44),
        ], calendar: utc)
        #expect(placed["q1"]?.timeAbove == start)
        #expect(placed["q1"]?.gapAbove == BubbleGap.none)
        #expect(placed["q2"]?.timeAbove == nil)
        #expect(placed["q3"]?.timeAbove == start.addingTimeInterval(44 * 60))
        #expect(placed["q3"]?.gapAbove == .newMatter)
    }

    @Test("ADR 0430") func noTimeLineComesBetweenAQuestionAndItsAnswerHoweverLongItTookNorForWordsSentBeforeIt() {
        let placed = BubbleLayout.place([
            asked("trip", minute: 0),
            .line(id: "step", matter: .about("trip")),
            answer("plan", to: "trip", minute: 40),
            asked("news", minute: 2),
            asked("later", minute: 56),
        ], calendar: utc)
        #expect(placed["plan"]?.timeAbove == nil)
        #expect(placed["plan"]?.gapAbove == .answer)
        #expect(placed["news"]?.timeAbove == nil)
        #expect(placed["later"]?.timeAbove == start.addingTimeInterval(56 * 60))
    }

    @Test func aNewDayStartsATimeLineEvenWithinFifteenMinutes() {
        var calendar = utc
        calendar.timeZone = TimeZone(identifier: "Asia/Tokyo") ?? .gmt
        let beforeMidnight = calendar.date(from: DateComponents(year: 2026, month: 12, day: 3, hour: 23, minute: 55)) ?? start
        let placed = BubbleLayout.place([
            BubbleEntry(id: "q1", speaker: .owner, at: beforeMidnight, matter: .about("q1")),
            BubbleEntry(id: "a1", speaker: .her, at: beforeMidnight.addingTimeInterval(6 * 60), matter: .about("q1"), staysWithItsQuestion: true),
            BubbleEntry(id: "q2", speaker: .owner, at: beforeMidnight.addingTimeInterval(7 * 60), matter: .about("q2")),
        ], calendar: calendar)
        #expect(placed["a1"]?.timeAbove == nil)
        #expect(placed["q2"]?.timeAbove == beforeMidnight.addingTimeInterval(7 * 60))
    }
}
