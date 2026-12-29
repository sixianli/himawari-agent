import Foundation
import Testing
@testable import HimawariCore

@Suite struct OwnerSkillsTests {
    private static func payload(_ json: String) -> Data { Data(#"{"payload":\#(json)}"#.utf8) }

    private func detail(versions: [(Int, Bool)], hasBundled: Bool = false) -> OwnerSkillDetail {
        OwnerSkillDetail(
            name: "expense-report", hasBundled: hasBundled, quotes: [], reads: 0, lastReadAt: nil, files: [],
            versions: versions.map { .init(version: $0.0, reason: nil, createdAt: Date(timeIntervalSince1970: 0), current: $0.1) }
        )
    }

    @Test func theListTellsYoursFromBuiltInAndKeepsWhetherItIsOn() throws {
        let skills = try SkillsSnapshot.decode(Self.payload(#"{"skills":[{"name":"expense-report","title":"做报销表","description":"把收据整理成报销表时用","origin":"owner","enabled":true,"broken":false,"version":2},{"name":"documents","title":"做文档","description":"做文档时用","origin":"bundled","enabled":false,"broken":false,"version":null}],"generatedAt":"2026-12-22T00:31:00.000Z"}"#)).skills
        #expect(skills.map(\.origin) == [.owner, .bundled])
        #expect(skills.map(\.enabled) == [true, false])
        #expect(skills.map(\.version) == [2, nil])
    }

    @Test func theDetailSeparatesTheTextFromTheFilesNextToIt() throws {
        let detail = try OwnerSkillDetail.decode(Self.payload(#"{"name":"expense-report","title":"做报销表","description":"d","origin":"owner","enabled":true,"broken":false,"version":1,"hasBundled":false,"quotes":[{"text":"日期要用收据上的","saidAt":"2026-12-12T00:31:00.000Z"}],"reads":4,"lastReadAt":null,"files":[{"path":"SKILL.md","text":"每张收据一行","sizeBytes":18},{"path":"scripts/check.py","text":null,"sizeBytes":3}],"versions":[{"version":1,"reason":null,"createdAt":"2026-12-12T00:31:00.000Z","current":true}],"generatedAt":"2026-12-22T00:31:00.000Z"}"#))
        #expect(detail.body == "每张收据一行")
        #expect(detail.otherFiles.map(\.path) == ["scripts/check.py"])
        #expect(detail.quotes.map(\.text) == ["日期要用收据上的"])
        #expect(detail.lastReadAt == nil)
    }

    @Test func theTrialAddsUpWithAndWithoutTheSkillAndLeavesOutTheSideThatWasNotRun() throws {
        func trial(_ json: String) throws -> OwnerSkillTrial? {
            try OwnerSkillDetail.decode(Self.payload(#"{"name":"n","hasBundled":false,"quotes":[],"reads":0,"lastReadAt":null,"files":[],"versions":[]\#(json)}"#)).trial
        }
        let better = try trial(#","trial":{"state":"better","checks":[{"text":"日期用收据上的","candidate":2,"baseline":1,"tasks":2},{"text":"分类各有小计","candidate":2,"baseline":0,"tasks":2}]}"#)
        #expect(better?.score == .init(candidate: 4, baseline: 1, total: 4))
        let unneeded = try trial(#","trial":{"state":"not_needed","checks":[{"text":"日期用收据上的","candidate":null,"baseline":2,"tasks":2}]}"#)
        #expect(unneeded?.state == .notNeeded)
        #expect(unneeded?.score == .init(candidate: nil, baseline: 2, total: 2))
        #expect(try trial(#","trial":{"state":"running","checks":[]}"#)?.score == nil)
        #expect(try trial(#","trial":null"#) == nil)
        #expect(try trial("") == nil)
    }

    @Test func whatEachSideMadeKeepsASideThatWasNotRunApartFromOneThatMadeNothing() throws {
        let work = try OwnerSkillTrialWork.decode(Self.payload(#"{"name":"n","tasks":[{"objective":"整理收据","candidate":{"conclusion":null,"files":[{"path":"a.md","text":null,"sizeBytes":3}],"checks":[{"text":"日期","outcome":"unverified","reason":"没有日期"}]},"baseline":null}],"generatedAt":"2026-12-22T00:31:00.000Z"}"#))
        #expect(work.tasks.first?.candidate?.files.first?.text == nil)
        #expect(work.tasks.first?.candidate?.checks.first?.outcome == .unverified)
        #expect(work.tasks.first?.baseline == nil)
    }

    @Test func aVersionOffersTheOneBeforeWhenInUseAndItselfWhenNot() {
        let current = detail(versions: [(3, true), (1, false)])
        #expect(SkillReturn.offered(viewing: 3, detail: current) == .version(1))
        #expect(SkillReturn.offered(viewing: 1, detail: current) == .version(1))
    }

    @Test func theFirstVersionInUseOnlyGoesBackToABuiltInOneThatExists() {
        #expect(SkillReturn.offered(viewing: 1, detail: detail(versions: [(1, true)])) == nil)
        #expect(SkillReturn.offered(viewing: 1, detail: detail(versions: [(1, true)], hasBundled: true)) == .bundled)
        #expect(SkillReturn.offered(viewing: 7, detail: detail(versions: [(1, true)], hasBundled: true)) == nil)
    }

    @Test func foldedLinesOfAChangeOpenFromTheTextThatCameWithIt() {
        let file = OwnerSkillDiff.File(
            path: "SKILL.md", text: "一\n二\n三\n四", kind: .lines, added: 1, removed: 0, beforeLineCount: 3, afterLineCount: 4,
            hunks: [.init(oldStart: 3, oldLines: 1, newStart: 3, newLines: 2, lines: [
                .init(change: .context, oldNumber: 3, newNumber: 3, parts: [.init(text: "三", changed: false)]),
                .init(change: .added, oldNumber: nil, newNumber: 4, parts: [.init(text: "四", changed: false)]),
            ])]
        )
        #expect(file.rows(expanded: []).first == .folded(id: 0, count: 2))
        #expect(file.rows(expanded: [0]).count == 4)
    }

    @Test func anAnswerCarriesTheSkillsItsRunSavedAndAnOlderServerSendsNone() throws {
        func message(_ field: String) throws -> ThreadMessage {
            try JSONDecoder().decode(ThreadMessage.self, from: Data(#"{"messageId":"m1","sequence":2,"role":"agent","contentRef":"text:m1","status":"committed","runId":"run-1","committedAt":"2026-12-22T01:00:00Z"\#(field)}"#.utf8))
        }
        #expect(try message(#","skillNotices":[{"name":"expense-report","title":"做报销表","version":2}]"#).skillNotices == [SkillNotice(name: "expense-report", title: "做报销表", version: 2)])
        #expect(try message("").skillNotices.isEmpty)
    }
}
