import Foundation
import HimawariCore
import Testing
@testable import HimawariChat

struct OwedNoticeTests {
    private func message(_ notices: String?) throws -> ThreadMessage {
        let field = notices.map { #","owedNotices":\#($0)"# } ?? ""
        let json = #"{"messageId":"m1","sequence":2,"role":"agent","contentRef":"text:m1","status":"committed","runId":"run-1","committedAt":"2026-12-22T01:00:00Z"\#(field)}"#
        return try JSONDecoder().decode(ThreadMessage.self, from: Data(json.utf8))
    }

    @Test func aReplyCarriesWhatItsRunRecordedAsOwed() throws {
        #expect(try message(#"[{"itemId":"owed-1","missing":"打电话"}]"#).owedNotices == [OwedNotice(itemId: "owed-1", missing: "打电话")])
    }

    @Test func aReplyThatRecordedNothingShowsNoLine() throws {
        #expect(try message(nil).owedNotices.isEmpty)
        #expect(try message("[]").owedNotices.isEmpty)
    }

    @Test func theLineNamesEachMissingAbilityOnce() {
        let line = OwedNoticeLine.summary([
            OwedNotice(itemId: "a", missing: "打电话"),
            OwedNotice(itemId: "b", missing: "自己的邮箱"),
            OwedNotice(itemId: "c", missing: "打电话"),
        ])
        #expect(line.components(separatedBy: "打电话").count == 2)
        #expect(line.contains("自己的邮箱"))
    }

    @Test func aReplyCarriesTheToolItWaitsForAndAnOrdinaryOneDoesNot() throws {
        let json = #"{"messageId":"m1","sequence":2,"role":"agent","contentRef":"text:m1","status":"committed","runId":"run-1","committedAt":"2026-12-22T01:00:00Z","waitNotices":[{"itemId":"r-0123456789","tool":"联网搜索"}]}"#
        #expect(try JSONDecoder().decode(ThreadMessage.self, from: Data(json.utf8)).waitNotices == [WaitNotice(itemId: "r-0123456789", tool: "联网搜索")])
        #expect(try message(nil).waitNotices.isEmpty)
    }

    @Test func theWaitLineNamesEachToolOnce() {
        let line = WaitNoticeLine.summary([
            WaitNotice(itemId: "a", tool: "联网搜索"),
            WaitNotice(itemId: "b", tool: "联网搜索"),
        ])
        #expect(line.components(separatedBy: "联网搜索").count == 2)
    }
}
