import Foundation
import HimawariCore
import Testing
@testable import HimawariChat

struct MemoryNoticeTests {
    private func message(_ notices: String?) throws -> ThreadMessage {
        let field = notices.map { #","memoryNotices":\#($0)"# } ?? ""
        let json = #"{"messageId":"m1","sequence":2,"role":"agent","contentRef":"text:m1","status":"committed","runId":"run-1","committedAt":"2026-12-06T01:00:00Z"\#(field)}"#
        return try JSONDecoder().decode(ThreadMessage.self, from: Data(json.utf8))
    }

    @Test func aReplyCarriesTheMemoryBatchesItsRunMade() throws {
        let decoded = try message(#"[{"batchId":"cascade:7","kind":"cascade","changed":2,"trashed":0,"unsure":1,"stale":0},{"batchId":"dream:3","kind":"dream","changed":1,"trashed":2,"unsure":0,"stale":0}]"#)
        #expect(decoded.memoryNotices == [
            MemoryNotice(batchId: "cascade:7", kind: .cascade, changed: 2, trashed: 0, unsure: 1, stale: 0),
            MemoryNotice(batchId: "dream:3", kind: .dream, changed: 1, trashed: 2, unsure: 0, stale: 0),
        ])
    }

    @Test func aReplyWhoseRunMadeSeveralCascadesOpensAllOfThemFromOneLine() throws {
        let decoded = try message(#"[{"batchId":"cascade:17","batchIds":["cascade:17","cascade:18"],"kind":"cascade","changed":0,"trashed":0,"unsure":1,"stale":0}]"#)
        let notice = try #require(decoded.memoryNotices.first)
        #expect(decoded.memoryNotices.count == 1)
        #expect(notice.batchIds == ["cascade:17", "cascade:18"])
        #expect(MemoryNotice(batchId: "cascade:7", kind: .cascade, changed: 1, trashed: 0, unsure: 0, stale: 0).batchIds == ["cascade:7"])
    }

    @Test func aReplyWithoutMemoryChangesShowsNoLine() throws {
        #expect(try message(nil).memoryNotices.isEmpty)
        #expect(try message("[]").memoryNotices.isEmpty)
    }

    @Test func theCascadeLineCountsWhatChangedAndWhatItWasUnsureAbout() {
        let line = MemoryNoticeLine.summary(MemoryNotice(batchId: "b", kind: .cascade, changed: 2, trashed: 1, unsure: 4, stale: 0))
        #expect(line.contains("3"))
        #expect(line.contains("4"))
        let unsureOnly = MemoryNoticeLine.summary(MemoryNotice(batchId: "b", kind: .cascade, changed: 0, trashed: 0, unsure: 5, stale: 0))
        #expect(unsureOnly.contains("5"))
        #expect(!unsureOnly.contains("0"))
    }

    @Test func theDreamLineCountsOnlyWhatItThrewAway() {
        let line = MemoryNoticeLine.summary(MemoryNotice(batchId: "b", kind: .dream, changed: 7, trashed: 2, unsure: 0, stale: 0))
        #expect(line.contains("2"))
        #expect(!line.contains("7"))
    }

    @Test func theCascadeLineAlsoCountsTheRulesItChanged() throws {
        let decoded = try message(#"[{"batchId":"cascade:8","kind":"cascade","changed":0,"trashed":0,"unsure":0,"stale":0,"rulesChanged":1,"rulesWaiting":0,"rulesUnsure":2}]"#)
        let notice = try #require(decoded.memoryNotices.first)
        #expect(notice == MemoryNotice(batchId: "cascade:8", kind: .cascade, changed: 0, trashed: 0, unsure: 0, stale: 0, rulesChanged: 1, rulesUnsure: 2))
        let line = MemoryNoticeLine.summary(notice)
        #expect(line.contains("1"))
        #expect(line.contains("2"))
        #expect(!line.isEmpty)
        #expect(!line.contains("0"))
    }
}
