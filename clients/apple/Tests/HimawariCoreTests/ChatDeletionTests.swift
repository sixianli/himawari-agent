import Foundation
import Testing
@testable import HimawariCore

@Suite("删几轮聊天")
struct ChatDeletionTests {
    private func message(_ id: String, _ sequence: Int, run: String?) throws -> ThreadMessage {
        let runId = run.map { #""runId":"\#($0)","# } ?? ""
        let json = #"{"messageId":"\#(id)","sequence":\#(sequence),"role":"owner",\#(runId)"contentRef":"text:\#(id)","status":"committed","committedAt":"2026-12-21T01:00:00Z"}"#
        return try JSONDecoder().decode(ThreadMessage.self, from: Data(json.utf8))
    }

    private func conversation() throws -> [ThreadMessage] {
        [
            try message("m1", 1, run: "run:a"), try message("m2", 2, run: "run:a"),
            try message("m3", 3, run: "run:b"), try message("m4", 4, run: "run:b"),
            try message("m5", 5, run: nil),
        ]
    }

    @Test("一问一答算同一轮，没有运行编号的消息自己算一轮")
    func aQuestionAndItsAnswerAreOneRound() throws {
        #expect(try conversation().map(ChatRounds.id) == ["run:a", "run:a", "run:b", "run:b", "m5"])
    }

    @Test("选了几轮就给每轮一条消息，按聊天里的先后")
    func eachPickedRoundIsNamedByItsFirstMessage() throws {
        let pick = try #require(ChatRoundPick(threadId: "t", rounds: ["m5", "run:b"], messages: try conversation()))
        #expect(pick.messageIds == ["m3", "m5"])
        #expect(pick.from == 3)
    }

    @Test("选中的轮已经不在聊天里，就没有东西可删")
    func nothingLeftToPick() throws {
        #expect(ChatRoundPick(threadId: "t", rounds: ["run:gone"], messages: try conversation()) == nil)
        #expect(ChatRoundPick(threadId: "t", rounds: [], messages: try conversation()) == nil)
    }

    @Test("还看得到其中一轮，就不算已经删掉")
    func deletedOnlyWhenEveryPickedRoundLeft() throws {
        let messages = try conversation()
        let pick = try #require(ChatRoundPick(threadId: "t", rounds: ["run:a", "run:b"], messages: messages))
        let deleted = DeletedRounds(pick: .rounds(pick), rounds: 2)
        #expect(!deleted.isGone(from: messages))
        #expect(!deleted.isGone(from: Array(messages.dropFirst(2))))
        #expect(deleted.isGone(from: Array(messages.dropFirst(4))))
    }

    @Test("每次删除的编号都是服务器认的样子，而且不重复")
    func deletionIdsMatchTheContract() throws {
        let ids = (0..<200).map { _ in ChatRounds.newDeletionId() }
        #expect(Set(ids).count == ids.count)
        for id in ids {
            #expect(try #/chat-deletion:[A-Za-z0-9_-]{22}/#.wholeMatch(in: id) != nil, "\(id)")
        }
    }

    @Test("先开始、后回来的那次读取不能盖住更新的结果")
    func anOlderFetchThatReturnsLateIsDropped() {
        var order = LoadOrder()
        let first = order.started("t")
        let second = order.started("t")
        let other = order.started("u")
        let newer = order.accept(second, for: "t")
        let older = order.accept(first, for: "t")
        let elsewhere = order.accept(other, for: "u")
        #expect(newer)
        #expect(!older)
        #expect(elsewhere)
        let third = order.started("t")
        let newest = order.accept(third, for: "t")
        #expect(newest)
    }

    @Test("按先后回来的读取都算数")
    func fetchesThatReturnInOrderAllCount() {
        var order = LoadOrder()
        let first = order.started("t")
        let second = order.started("t")
        let taken = [order.accept(first, for: "t"), order.accept(second, for: "t")]
        #expect(taken == [true, true])
    }
}
