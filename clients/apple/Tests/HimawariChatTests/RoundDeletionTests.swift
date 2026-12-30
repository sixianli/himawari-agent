import Foundation
import HimawariCore
import Testing
@testable import HimawariChat

@MainActor
struct RoundDeletionTests {
    private func message(_ id: String, _ sequence: Int, run: String?, role: String = "owner") throws -> ThreadMessage {
        let runId = run.map { #""runId":"\#($0)","# } ?? ""
        let json = #"{"messageId":"\#(id)","sequence":\#(sequence),"role":"\#(role)",\#(runId)"contentRef":"text:\#(id)","status":"committed","committedAt":"2026-12-21T01:00:00Z"}"#
        return try JSONDecoder().decode(ThreadMessage.self, from: Data(json.utf8))
    }

    private func rows() throws -> [ChatRow] {
        [
            .message(try message("m1", 1, run: "run:a")), .message(try message("m2", 2, run: "run:a", role: "agent")),
            .message(try message("m5", 5, run: "run:c")), .message(try message("m6", 6, run: "run:c", role: "agent")),
        ]
    }

    private func deleted(at sequence: Int) throws -> DeletedRounds {
        let pick = try #require(ChatRoundPick(threadId: "t", rounds: ["run:b"], messages: [try message("gone", sequence, run: "run:b")]))
        return DeletedRounds(pick: .rounds(pick), rounds: 1)
    }

    @Test func theDeletedLineStandsWhereTheRoundsWere() throws {
        #expect(ChatRow.placing(try deleted(at: 3), in: try rows()).map(\.id).firstIndex(of: "deleted") == 2)
        #expect(ChatRow.placing(try deleted(at: 0), in: try rows()).map(\.id).firstIndex(of: "deleted") == 0)
        #expect(ChatRow.placing(try deleted(at: 9), in: try rows()).map(\.id).firstIndex(of: "deleted") == 4)
        #expect(ChatRow.placing(try deleted(at: 1), in: []).map(\.id) == ["deleted"])
    }

    @Test("ADR 0430") func theDeletedLineNeverComesBetweenAQuestionAndItsLaterAnswer() throws {
        let rows: [ChatRow] = [
            .message(try message("m1", 1, run: "run:a")), .message(try message("m4", 4, run: "run:a", role: "agent")),
            .message(try message("m5", 5, run: "run:c")),
        ]
        #expect(ChatRow.placing(try deleted(at: 2), in: rows, staysWithItsQuestion: { $0 == "m4" }).map(\.id).firstIndex(of: "deleted") == 2)
    }

    @Test func theDeletedLineStandsUnderTheAnswerThatOfferedTheDeletion() throws {
        let offered = try JSONDecoder().decode(OfferedDeletion.self, from: Data(#"{"threadId":null,"messageIds":["m0"],"days":null}"#.utf8))
        let deleted = DeletedRounds(pick: .offered(OfferedDeletionPick(offered: offered, under: try message("m2", 2, run: "run:a", role: "agent"))), rounds: 1)
        #expect(ChatRow.placing(deleted, in: try rows()).map(\.id).firstIndex(of: "deleted") == 2)
    }

    @Test func aRoundHasOneCircleAndEveryPartOfItPicksTheWholeRound() throws {
        let rows = try rows()
        let marks = RoundMark.marks(in: rows, picking: RoundPicking(rounds: ["run:c"]))
        #expect(rows.map { marks[$0.id]?.leads } == [true, false, true, false])
        #expect(rows.map { marks[$0.id]?.picked } == [false, false, true, true])
        #expect(RoundMark.marks(in: rows, picking: nil).isEmpty)
    }

    @Test func theLineUnderWordsHandedToAnotherJobGoesWithTheRoundThatSaidThem() throws {
        let receipt = ChatRow.receipt(ReceiptRow(messageId: "m5", note: .heard(job: nil)))
        let rows = try [rows()[2], receipt, rows()[3]]
        let marks = RoundMark.marks(in: rows, picking: RoundPicking(rounds: ["run:c"]))
        #expect(rows.map { marks[$0.id]?.picked } == [true, true, true])
        #expect(rows.map { marks[$0.id]?.leads } == [true, false, false])
        #expect(ChatRow.placing(try deleted(at: 9), in: [rows[0], receipt]).map(\.id).last == "deleted")
    }

    @Test func tappingARoundTwiceLeavesItUnpickedAndRoundsThatLeftAreForgotten() {
        var picking = RoundPicking(rounds: ["run:a"])
        picking.toggle("run:b")
        #expect(picking.rounds == ["run:a", "run:b"])
        picking.toggle("run:a")
        #expect(picking.rounds == ["run:b"])
        picking.toggle("run:c")
        picking.keep(["run:c", "run:d"])
        #expect(picking.rounds == ["run:c"])
    }

    @Test func deleteIsTheLastMenuEntryAndOnlyWhenItCanBeDone() {
        let without = MessageMenuActions(reply: {}, copy: {}, select: {})
        #expect(!without.entries.contains { $0.destructive })
        let with = MessageMenuActions(reply: {}, copy: {}, select: {}, steps: {}, delete: {})
        #expect(with.entries.last?.id == "delete")
        #expect(with.entries.filter(\.destructive).map(\.id) == ["delete"])
    }

    @Test func aDeletedRoundLeavesNoTextInTheChatAndComesBackWhenPutBack() async {
        let store = ChatStore.demo(DemoChatFixtures.severalRounds())
        let threadId = DemoChatFixtures.osakaThreadId
        #expect(store.messages(in: threadId).count == 6)
        await store.demoRead(DemoChatFixtures.severalRounds(removals: 1, without: [DemoChatFixtures.middleRunId]))
        #expect(store.messages(in: threadId).map(\.messageId) == ["m1", "m2", "m5", "m6"])
        #expect(store.texts["text:m3"] == nil)
        #expect(store.texts["text:m4"] == nil)
        await store.demoRead(DemoChatFixtures.severalRounds(removals: 2))
        #expect(store.messages(in: threadId).count == 6)
        #expect(store.texts["text:m3"] != nil)
    }
}
