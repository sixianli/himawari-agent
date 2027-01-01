import Foundation
import Testing
@testable import HimawariCore

@Suite struct HerWorkTests {
    private func at(_ text: String) -> Date { ISO8601DateFormatter().date(from: text)! }

    private func period(spoken: Int, rated: Int, useful: Int, unneeded: Int) -> DecisionStats.Period {
        DecisionStats.Period(start: at("2026-11-19T00:00:00Z"), end: at("2026-11-26T00:00:00Z"), spoken: spoken, rated: rated, useful: useful, unneeded: unneeded)
    }

    @Test func decodesWhySheDidSaySomethingAndKeepsUnknownCauseKinds() throws {
        let json = """
        {"type":"decision.spoken.snapshot","payload":{"messageId":"message:said:1","rating":"useful","decisions":[
          {"decisionId":"inbox:a","decidedAt":"2026-11-25T01:00:00.000Z","pushed":true,"reason":"会议改了","cause":{"kind":"mail","at":"2026-11-25T00:59:00.000Z","summary":"来自山田","memoryId":null}},
          {"decisionId":"inbox:b","decidedAt":"2026-11-25T01:00:00.000Z","pushed":true,"reason":"会议改了","cause":{"kind":"memory_saved","at":"2026-11-25T00:58:00.000Z","summary":null,"memoryId":"memory-12"}},
          {"decisionId":"inbox:c","decidedAt":"2026-11-25T01:00:00.000Z","pushed":false,"reason":null,"cause":{"kind":"something_new","at":"2026-11-25T00:58:00.000Z","summary":null,"memoryId":null}}
        ]}}
        """
        let explanation = try SpokenExplanation.decode(Data(json.utf8))
        #expect(explanation.rating == .useful)
        #expect(explanation.decisions.map(\.cause.kind) == [.mail, .memory, .other])
        #expect(explanation.decisions[1].cause.memoryId == "memory-12")
        #expect(explanation.reasons == ["会议改了"])
    }

    @Test func aRatingIsWithheldUntilEnoughMessagesWereRated() {
        let stats = DecisionStats(
            span: .week,
            minimumSamples: 5,
            current: period(spoken: 9, rated: 4, useful: 3, unneeded: 1),
            previous: period(spoken: 2, rated: 0, useful: 0, unneeded: 0),
            recall: nil,
            previousRecall: nil
        )
        #expect(stats.rate(.useful) == .tooFew(4))
        #expect(stats.rateTrend(.useful) == nil)
        #expect(stats.spokenTrend == .up)
        #expect(stats.recallTrend == nil)
    }

    @Test func ratesAndTrendsCompareOnlyWithHerOwnPreviousPeriod() {
        let stats = DecisionStats(
            span: .fourWeeks,
            minimumSamples: 5,
            current: period(spoken: 12, rated: 10, useful: 8, unneeded: 2),
            previous: period(spoken: 12, rated: 5, useful: 2, unneeded: 3),
            recall: .init(at: at("2026-11-25T00:00:00Z"), correct: 24, asked: 30),
            previousRecall: .init(at: at("2026-11-18T00:00:00Z"), correct: 25, asked: 30)
        )
        #expect(stats.rate(.useful) == .value(0.8, rated: 10, of: 12))
        #expect(stats.rate(.unneeded) == .value(0.2, rated: 10, of: 12))
        #expect(stats.rateTrend(.useful) == .up)
        #expect(stats.rateTrend(.unneeded) == .down)
        #expect(stats.spokenTrend == .same)
        #expect(stats.recallTrend == .down)
    }

    @Test func decodesTheVersionsOfOneFileNewestFirst() throws {
        let json = """
        {"payload":{"fileId":"thread-artifact:1","versions":[
          {"fileId":"thread-artifact:2","threadId":"t1","threadTitle":null,"name":"a.py","kind":"code","origin":"generated","mediaType":"text/x-python","sizeBytes":9,"version":2,"createdAt":"2026-11-24T01:00:00.000Z","deleted":false,"contentPath":"/api/device/v1/files/content/y"},
          {"fileId":"thread-artifact:1","threadId":"t1","threadTitle":null,"name":"a.py","kind":"code","origin":"generated","mediaType":"text/x-python","sizeBytes":5,"version":1,"createdAt":"2026-11-24T00:00:00.000Z","deleted":false,"contentPath":"/api/device/v1/files/content/x"}
        ],"generatedAt":"2026-11-26T00:00:00.000Z"}}
        """
        let lineage = try OwnerFileVersions.decode(Data(json.utf8))
        #expect(lineage.versions.map(\.version) == [2, 1])
        #expect(lineage.versions.map(\.fileId) == ["thread-artifact:2", "thread-artifact:1"])
    }

    @Test func decodesAFilePageAndTreatsUnknownKindsAsOther() throws {
        let json = """
        {"payload":{"files":[
          {"fileId":"thread-artifact:1","threadId":"t1","threadTitle":"周五去大阪","name":"行程.md","title":"大阪三天","section":"files","kind":"document","origin":"generated","mediaType":"text/markdown","sizeBytes":12,"version":2,"createdAt":"2026-11-24T00:00:00.000Z","deleted":false,"contentPath":"/api/device/v1/files/content/x"},
          {"fileId":"thread-artifact:2","threadId":"t1","threadTitle":null,"name":"clip.mov","kind":"video","origin":"uploaded","mediaType":"video/quicktime","sizeBytes":1,"version":1,"createdAt":"2026-11-24T00:00:00.000Z","deleted":true,"contentPath":null}
        ],"nextCursor":"abc","generatedAt":"2026-11-26T00:00:00.000Z"}}
        """
        let page = try OwnerFilePage.decode(Data(json.utf8))
        #expect(page.files.map(\.kind) == [.document, .other])
        #expect(page.files.map(\.canOpen) == [true, false])
        #expect(page.nextCursor == "abc")
        #expect(page.files.map(\.shownName) == ["大阪三天", "clip.mov"])
        #expect(page.files.map(\.section) == [.files, nil])
    }

    @Test func searchingLooksAcrossEverySectionAndBlankWordsAreNoSearch() {
        #expect(OwnerFileQuery(section: .photos, search: "  ") == .section(.photos))
        #expect(OwnerFileQuery(section: .photos, search: "  ").payload == ("photos", nil))
        #expect(OwnerFileQuery(section: .working, search: " 全球简报 ").payload == (nil, "全球简报"))
    }

    @Test func groupsFilesByTheDayAndMonthOfTheGivenCalendarKeepingTheirOrder() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: "Asia/Tokyo"))
        func file(_ id: String, _ at: String) throws -> OwnerFile {
            OwnerFile(fileId: id, threadId: "t", threadTitle: nil, name: id, kind: .image, origin: .generated, mediaType: "image/png", sizeBytes: 1, version: 1, createdAt: try Date(at, strategy: .iso8601))
        }
        let files = try [file("c", "2026-12-19T15:30:00Z"), file("b", "2026-12-19T14:30:00Z"), file("a", "2026-11-30T14:59:00Z")]
        let days = OwnerFileGroup.grouping(files, by: .day, calendar: calendar)
        #expect(days.map { $0.files.map(\.fileId) } == [["c"], ["b"], ["a"]])
        let months = OwnerFileGroup.grouping(files, by: .month, calendar: calendar)
        #expect(months.map { $0.files.map(\.fileId) } == [["c", "b"], ["a"]])
        #expect(OwnerFileGroup.grouping([], by: .day, calendar: calendar).isEmpty)
    }

    @Test func onlyAMessageTheServerMarksAsSpokenOffersWhy() throws {
        let base = #"{"messageId":"m","sequence":1,"role":"agent","contentRef":"c","status":"committed","turnId":null,"runId":"r","committedAt":"2026-11-26T00:00:00.000Z""#
        #expect(try JSONDecoder().decode(ThreadMessage.self, from: Data((base + #","spoken":true}"#).utf8)).spoken)
        #expect(try !JSONDecoder().decode(ThreadMessage.self, from: Data((base + #","spoken":false}"#).utf8)).spoken)
        #expect(try !JSONDecoder().decode(ThreadMessage.self, from: Data((base + "}").utf8)).spoken)
    }

    private static func fileJSON(_ id: String, version: Int) -> String {
        #"{"fileId":"\#(id)","threadId":"t1","threadTitle":null,"name":"garden.txt","kind":"document","origin":"generated","mediaType":"text/plain","sizeBytes":90,"version":\#(version),"createdAt":"2026-12-16T00:00:00.000Z","deleted":false,"contentPath":"/api/device/v1/files/content/\#(id)"}"#
    }

    private static func diffJSON(kind: String, body: String) -> Data {
        Data(#"{"payload":{"fileId":"f2","after":\#(fileJSON("f2", version: 2)),"before":\#(fileJSON("f1", version: 1)),"kind":"\#(kind)",\#(body),"generatedAt":"2026-12-16T00:00:00.000Z"}}"#.utf8)
    }

    private static let changedLineSix = #""added":2,"removed":1,"beforeLineCount":12,"afterLineCount":13,"hunks":[{"oldStart":3,"oldLines":10,"newStart":3,"newLines":11,"lines":[{"change":"context","oldNumber":3,"newNumber":3,"parts":[{"text":"line 3","changed":false}]},{"change":"context","oldNumber":4,"newNumber":4,"parts":[{"text":"line 4","changed":false}]},{"change":"context","oldNumber":5,"newNumber":5,"parts":[{"text":"line 5","changed":false}]},{"change":"removed","oldNumber":6,"newNumber":null,"parts":[{"text":"line 6","changed":false}]},{"change":"added","oldNumber":null,"newNumber":6,"parts":[{"text":"line 6 ","changed":false},{"text":"changed","changed":true}]},{"change":"context","oldNumber":7,"newNumber":7,"parts":[{"text":"line 7","changed":false}]},{"change":"context","oldNumber":8,"newNumber":8,"parts":[{"text":"line 8","changed":false}]},{"change":"context","oldNumber":9,"newNumber":9,"parts":[{"text":"line 9","changed":false}]},{"change":"added","oldNumber":null,"newNumber":10,"parts":[{"text":"inserted","changed":false}]},{"change":"context","oldNumber":10,"newNumber":11,"parts":[{"text":"line 10","changed":false}]},{"change":"context","oldNumber":11,"newNumber":12,"parts":[{"text":"line 11","changed":false}]},{"change":"context","oldNumber":12,"newNumber":13,"parts":[{"text":"line 12","changed":false}]}]}]"#

    private static let insertedLineThree = #""added":1,"removed":0,"beforeLineCount":12,"afterLineCount":13,"hunks":[{"oldStart":1,"oldLines":5,"newStart":1,"newLines":6,"lines":[{"change":"context","oldNumber":1,"newNumber":1,"parts":[{"text":"line 1","changed":false}]},{"change":"context","oldNumber":2,"newNumber":2,"parts":[{"text":"line 2","changed":false}]},{"change":"added","oldNumber":null,"newNumber":3,"parts":[{"text":"new","changed":false}]},{"change":"context","oldNumber":3,"newNumber":4,"parts":[{"text":"line 3","changed":false}]},{"change":"context","oldNumber":4,"newNumber":5,"parts":[{"text":"line 4","changed":false}]},{"change":"context","oldNumber":5,"newNumber":6,"parts":[{"text":"line 5","changed":false}]}]}]"#

    @Test func decodesTheServerFileDiffAndFoldsTheUnchangedLinesBeforeTheFirstChange() throws {
        let diff = try OwnerFileDiff.decode(Self.diffJSON(kind: "lines", body: Self.changedLineSix))
        #expect(diff.kind == .lines)
        #expect(diff.before?.fileId == "f1")
        #expect(diff.added == 2)
        #expect(diff.removed == 1)
        let rows = diff.rows(expanded: [], afterLines: nil)
        #expect(rows.first == .folded(id: 0, count: 2))
        #expect(rows.count == 13)
        guard case .line(let changed) = rows[5] else { Issue.record("row 5 is not a line"); return }
        #expect(changed.change == .added)
        #expect(changed.text == "line 6 changed")
        #expect(changed.parts.filter(\.changed).map(\.text) == ["changed"])
        #expect(Set(rows.map(\.id)).count == rows.count)
    }

    @Test func expandingAFoldShowsTheRealLinesWithBothNumbers() throws {
        let diff = try OwnerFileDiff.decode(Self.diffJSON(kind: "lines", body: Self.changedLineSix))
        let after = (1...13).map { $0 == 6 ? "line 6 changed" : $0 == 10 ? "inserted" : "line \($0 > 10 ? $0 - 1 : $0)" }
        let rows = diff.rows(expanded: [0], afterLines: after)
        #expect(Array(rows.prefix(2)) == [
            .line(.init(change: .context, oldNumber: 1, newNumber: 1, parts: [.init(text: "line 1", changed: false)])),
            .line(.init(change: .context, oldNumber: 2, newNumber: 2, parts: [.init(text: "line 2", changed: false)])),
        ])
        #expect(!rows.contains { if case .folded = $0 { true } else { false } })
    }

    @Test func theFoldAfterTheLastChangeCountsOldNumbersFromTheShiftedLines() throws {
        let diff = try OwnerFileDiff.decode(Self.diffJSON(kind: "lines", body: Self.insertedLineThree))
        #expect(diff.rows(expanded: [], afterLines: nil).last == .folded(id: 1, count: 7))
        let after = ["line 1", "line 2", "new"] + (3...12).map { "line \($0)" }
        let last = diff.rows(expanded: [1], afterLines: after).last
        #expect(last == .line(.init(change: .context, oldNumber: 12, newNumber: 13, parts: [.init(text: "line 12", changed: false)])))
    }

    private static func heldJSON(change: String, state: String, body: String) -> Data {
        Data(#"{"payload":{"approvalRequestId":"approval-1","change":"\#(change)","state":"\#(state)","current":\#(fileJSON("f1", version: 1)),"proposedSizeBytes":null,"expiresAt":"2026-12-17T00:00:00.000Z","kind":"lines",\#(body),"generatedAt":"2026-12-16T00:00:00.000Z"}}"#.utf8)
    }

    @Test func aHeldChangeExpandsItsUnchangedLinesFromTheFileAsItIsNow() throws {
        let held = try HeldFileChange.decode(Self.heldJSON(change: "modified", state: "pending", body: Self.insertedLineThree))
        #expect(held.change == .modified)
        #expect(held.waiting)
        #expect(held.current?.fileId == "f1")
        #expect(held.rows(expanded: [], beforeLines: nil).last == .folded(id: 1, count: 7))
        let now = (1...12).map { "line \($0)" }
        #expect(held.rows(expanded: [1], beforeLines: now).last == .line(.init(change: .context, oldNumber: 12, newNumber: 13, parts: [.init(text: "line 12", changed: false)])))
        #expect(held.rows(expanded: [1], beforeLines: Array(now.prefix(5))).last == .folded(id: 1, count: 7))
    }

    @Test func aHeldDeletionIsReadAsNoLongerWaitingOnceAnswered() throws {
        let gone = #""added":0,"removed":1,"beforeLineCount":1,"afterLineCount":0,"hunks":[{"oldStart":1,"oldLines":1,"newStart":0,"newLines":0,"lines":[{"change":"removed","oldNumber":1,"newNumber":null,"parts":[{"text":"<html>pvz</html>","changed":false}]}]}]"#
        let held = try HeldFileChange.decode(Self.heldJSON(change: "deleted", state: "dropped", body: gone))
        #expect(held.change == .deleted)
        #expect(!held.waiting)
        #expect(held.rows(expanded: [], beforeLines: nil).count == 1)
    }

    private func heldFile(_ path: String, recoverable: Bool = true, state: String = "pending") -> HeldFile {
        HeldFile(path: path, state: state, recoverable: recoverable, current: nil)
    }

    @Test func theFilesOfADeletionAreReadWithWhetherEachCanComeBack() throws {
        let files = #""added":0,"removed":0,"beforeLineCount":0,"afterLineCount":0,"hunks":[],"files":[{"path":"design/a.png","state":"pending","recoverable":true,"current":\#(Self.fileJSON("f1", version: 1))},{"path":"design/b.png","state":"applied","recoverable":false,"current":null}]"#
        let held = try #require(try HeldFileChange.decode(Self.heldJSON(change: "deleted", state: "pending", body: files)).files)
        #expect(held.map(\.path) == ["design/a.png", "design/b.png"])
        #expect(held.map(\.recoverable) == [true, false])
        #expect(held[0].current?.fileId == "f1")
        #expect(held[1].name == "b.png" && held[1].deleted && !held[1].waiting)
    }

    @Test func keepingAFileTakesItOutOfWhatGoesAndOutOfTheWarning() {
        let files = [heldFile("a.png"), heldFile("x/b.png", recoverable: false)]
        #expect(HeldDeletion(files: files).recovery == .some(lost: ["b.png"]))
        let keepsB = HeldDeletion(files: files, kept: ["x/b.png", "gone.png"])
        #expect(keepsB.going.map(\.path) == ["a.png"])
        #expect(keepsB.keptPaths == ["x/b.png"])
        #expect(keepsB.recovery == .all)
        #expect(HeldDeletion(files: files, kept: ["a.png"]).recovery == HeldDeletion.Recovery.none(["b.png"]))
        let keepsAll = HeldDeletion(files: files, kept: ["a.png", "x/b.png"])
        #expect(keepsAll.going.isEmpty && keepsAll.recovery == nil)
        #expect(HeldDeletion(files: [heldFile("a.png", state: "applied")]).going.isEmpty)
    }

    @Test func aDiffThatIsNotByLineHasNoRowsAndUnknownKindsReadAsUnavailable() throws {
        let counts = #""added":0,"removed":0,"beforeLineCount":0,"afterLineCount":0,"hunks":[]"#
        for (kind, expected) in [("side_by_side", OwnerFileDiff.Kind.sideBySide), ("too_large", .tooLarge), ("unavailable", .unavailable), ("hologram", .unavailable)] {
            let diff = try OwnerFileDiff.decode(Self.diffJSON(kind: kind, body: counts))
            #expect(diff.kind == expected)
            #expect(diff.rows(expanded: [0], afterLines: []).isEmpty)
        }
    }

    @Test func theUnchangedLinesOfAPackedJSONFileAreTheOnesTheServerCompared() {
        let packed = #"{"a":1,"b":[2,3]}"#
        #expect(OwnerFileDiff.lines(of: packed, count: 7)?[1] == "  \"a\": 1,")
        #expect(OwnerFileDiff.lines(of: packed, count: 1) == [packed])
        #expect(OwnerFileDiff.lines(of: "一\n二\n", count: 2) == ["一", "二", ""])
        #expect(OwnerFileDiff.lines(of: packed, count: 3) == nil)
    }
}
