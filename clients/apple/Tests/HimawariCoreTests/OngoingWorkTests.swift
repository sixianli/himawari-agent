import Foundation
import Testing
@testable import HimawariCore

@Suite struct OngoingWorkTests {
    private func aside(_ id: String, for question: String?, _ line: ProcessLine, received second: TimeInterval = 0, title: String? = nil, revision: Int = 1, status: String = "running", tookStep: Bool? = true) -> BackgroundWork.Round {
        BackgroundWork.Round(runId: id, threadId: "main", revision: revision, status: status, title: title, progress: RoundProgress(messageId: question, forMessageId: question, receivedAt: Chat.start.addingTimeInterval(second), inBackground: true, tookStep: tookStep, line: line))
    }

    private func sub(_ id: String, for question: String?, status: BackgroundWork.Subthread.Status = .open, waiting: Bool = false, openedBy run: String? = nil, second: TimeInterval = 0) -> BackgroundWork.Subthread {
        let at = Chat.start.addingTimeInterval(second)
        return BackgroundWork.Subthread(subthreadId: id, status: status, activity: .running, openedAt: at, updatedAt: at, budgetMicros: 1, runs: [
            .init(runId: "\(id)-1", status: "completed", startedAt: at, updatedAt: at),
            .init(runId: "\(id)-2", status: "running", startedAt: at.addingTimeInterval(5), updatedAt: at.addingTimeInterval(5)),
        ], waitingApproval: waiting, openedByRunId: run, forMessageId: question)
    }

    private func ongoing(_ rounds: [BackgroundWork.Round] = [], _ matters: [BackgroundWork.Matter] = [], chat: [ThreadRunSummary] = []) -> OngoingWork {
        OngoingWork(work: BackgroundWork(matters: matters, rounds: rounds), chat: chat, threadId: "main")
    }

    @Test func aQuestionBeingAnsweredInTheChatIsNotAJob() {
        let now = ongoing(chat: [Chat.run("r1", for: "q1", Chat.step("看邮件")), Chat.run("r2", for: "q2", .queued)])
        #expect(now.jobs.isEmpty)
        #expect(now.strip == nil)
        #expect(now.underWay.map(\.id) == ["q1", "q2"])
        #expect(OngoingWork.none.strip == nil)
        #expect(ongoing(chat: [Chat.run("r1", for: "q1", .done), Chat.run("r2", for: "q2", Chat.broke), Chat.run("r3", for: "q3", .stopped)]).underWay.isEmpty)
    }

    @Test func anAnswerThatOnlyTalksIsNotAJobEvenAfterYouSaySomethingElse() {
        let answer = ProcessLine.working(.init(activity: .answering, text: nil, icon: "", startedAt: Chat.start))
        #expect(ongoing([aside("r1", for: "q1", answer, tookStep: false)], chat: [Chat.run("r2", for: "q2", .queued)]).jobs.isEmpty)
        #expect(ongoing([aside("r1", for: "q1", answer, tookStep: true)]).strip == .working(1))
        #expect(ongoing([aside("r1", for: "q1", answer, tookStep: nil)]).strip == .working(1))
    }

    @Test func jobsMovedAsideAreCountedAndTheNewQuestionIsNot() {
        let now = ongoing([aside("r1", for: "q1", Chat.step("x")), aside("r2", for: "q2", .queued, received: 1)], chat: [Chat.run("r3", for: "q3", .queued, received: 2)])
        #expect(now.strip == .working(2))
        #expect(now.jobs.map(\.id) == ["q1", "q2"])
    }

    @Test func aQuestionThatHandedWorkOutIsAJobWhileItIsStillBeingAnswered() {
        let now = ongoing([], [.init(matter: "机票", subthreads: [sub("s1", for: "q1")])], chat: [Chat.run("r1", for: "q1", Chat.step("x"))])
        #expect(now.jobs.map(\.id) == ["q1"])
        #expect(now.jobs.first?.round?.id == "r1")
    }

    @Test func aJobWaitingForYouIsNamedFirstAndTheTotalOnlyWhenThereIsMore() {
        #expect(ongoing([aside("r1", for: "q1", .waiting)]).strip == .waiting(1, ofAll: nil))
        #expect(ongoing([aside("r1", for: "q1", .waiting), aside("r2", for: "q2", Chat.step("x"))]).strip == .waiting(1, ofAll: 2))
        #expect(ongoing(chat: [Chat.run("r1", for: "q1", .waiting)]).strip == nil)
    }

    @Test func subthreadsBelongToTheWordsThatStartedThem() throws {
        let now = ongoing(
            [aside("r1", for: "q1", Chat.step("x"))],
            [.init(matter: "机票", subthreads: [sub("s1", for: "q1", waiting: true)]), .init(matter: "旧数据", subthreads: [sub("s2", for: nil, second: 9)]), .init(matter: "做完的", subthreads: [sub("s3", for: "q0", status: .returned)])]
        )
        #expect(now.jobs.map(\.id) == ["q1", "matter:旧数据"])
        let trip = try #require(now.jobs.first)
        #expect(trip.matters.map(\.matter) == ["机票"])
        #expect(trip.waitingRuns == ["s1-2"])
        #expect(now.jobs.last?.question == nil)
        #expect(now.jobs.last?.title == "旧数据")
        #expect(now.strip == .waiting(1, ofAll: 2))
    }

    @Test func aRoundHimawariStartedKeepsItsOwnSubthreads() {
        let now = ongoing([aside("event", for: nil, .waiting, title: "看新邮件")], [.init(matter: "回信", subthreads: [sub("s1", for: nil, openedBy: "event")])])
        #expect(now.jobs.map(\.id) == ["event"])
        #expect(now.jobs.first?.title == "看新邮件")
        #expect(now.jobs.first?.waitingRuns == ["event"])
    }

    @Test func theChatsNewerWordOnARoundWins() {
        let listed = [aside("r1", for: "q1", Chat.step("旧"))]
        #expect(ongoing(listed, chat: [ThreadRunSummary(runId: "r1", revision: 2, status: "completed", progress: Chat.run("r1", for: "q1", .done).progress)]).jobs.isEmpty)
        #expect(ongoing(listed, chat: [ThreadRunSummary(runId: "r1", revision: 2, status: "awaiting_approval", progress: Chat.run("r1", for: "q1", .waiting).progress)]).strip == .waiting(1, ofAll: nil))
    }

    @Test func aRoundThatIsNotInTheChatFollowsItsOwnPushes() {
        let work = BackgroundWork(matters: [], rounds: [aside("event", for: nil, Chat.step("旧"), revision: 3)])
        func push(_ revision: Int, _ line: ProcessLine) -> ExecutionPush {
            ExecutionPush(threadId: "main", runId: "event", runRevision: revision, runStatus: "running", progress: Chat.run("event", for: nil, line).progress, afterSequence: 0, traceSequence: 1, records: [])
        }
        #expect(work.following(push(4, .waiting)).rounds.first?.progress.line == .waiting)
        #expect(work.following(push(2, .waiting)) == work)
    }

    @Test func aRoundReadsBackFromTheServer() throws {
        let json = #"{"runId":"run:1","threadId":"t","revision":4,"status":"awaiting_approval","title":null,"startedBy":"owner","progress":{"messageId":"m1","forMessageId":"m1","receivedAt":"2026-12-23T05:22:00.000Z","startedAt":null,"waitedForRunId":null,"inBackground":true,"line":{"kind":"waiting"}}}"#
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom(DeviceAPI.timestamp)
        let round = try decoder.decode(BackgroundWork.Round.self, from: Data(json.utf8))
        #expect(round.progress.line == .waiting)
        #expect(round.revision == 4)
        #expect(round.progress.startedAt == nil)
    }
}
