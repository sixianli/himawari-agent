import Foundation
import Testing
@testable import HimawariCore

struct Shown: Equatable {
    let entries: [String]
    let quotes: [String: String]
}

enum Chat {
    static let start = Date(timeIntervalSince1970: 1_800_000_000)

    static func message(_ id: String, _ role: MessageRole, run: String? = nil, _ sequence: Int = 0) -> ThreadMessage {
        ThreadMessage(messageId: id, sequence: sequence, role: role, contentRef: "ref-\(id)", status: .committed, turnId: nil, runId: run, committedAt: "2026-12-23T02:00:00Z")
    }

    static func run(_ id: String, for question: String?, _ line: ProcessLine, inBackground: Bool = false, received second: TimeInterval = 0) -> ThreadRunSummary {
        let status = switch line {
        case .queued: "accepted"
        case .working: "running"
        case .waiting: "awaiting_approval"
        case .failed: "failed"
        case .stopped: "cancelled"
        case .done: "completed"
        }
        return ThreadRunSummary(
            runId: id,
            revision: 1,
            status: status,
            progress: RoundProgress(messageId: question, forMessageId: question, receivedAt: start.addingTimeInterval(second), inBackground: inBackground, line: line)
        )
    }

    static func step(_ text: String) -> ProcessLine {
        .working(.init(activity: .step, text: text, icon: "world", startedAt: start))
    }

    static let broke = ProcessLine.failed(RunFailure(reasonCode: "PI_MODEL_UNAVAILABLE", triedAgain: false))

    static func shown(_ messages: [ThreadMessage], _ runs: [ThreadRunSummary]) -> Shown {
        let page = TranscriptLayout.page(messages: messages, runs: runs)
        return Shown(entries: page.entries.map { entry in
            switch entry {
            case let .message(message): message.messageId
            case let .process(round): "[\(round.messageId):\(round.runId)\(round.resultId.map { "→\($0)" } ?? "")]"
            }
        }, quotes: page.quotes)
    }
}

@Suite struct TranscriptLayoutTests {
    private let old = Chat.message("old", .owner, run: "r1")
    private let mail = Chat.message("mail", .owner, run: "r2")

    @Test func theOldJobsStepStaysUnderItsOwnWordsWhenANewQuestionIsAsked() {
        let shown = Chat.shown([old, mail], [
            Chat.run("r1", for: "old", Chat.step("打开 yodobashi.com"), inBackground: true),
            Chat.run("r2", for: "mail", .working(.init(activity: .preparing, startedAt: Chat.start))),
        ])
        #expect(shown.entries == ["old", "[old:r1]", "mail", "[mail:r2]"])
        #expect(shown.quotes.isEmpty)
    }

    @Test func theLineComesAfterWhatThatRoundAlreadySaid() {
        let said = Chat.message("said", .agent, run: "r1")
        #expect(Chat.shown([old, said, mail], [Chat.run("r1", for: "old", Chat.step("x")), Chat.run("r2", for: "mail", .queued)]).entries == ["old", "said", "[old:r1]", "mail", "[mail:r2]"])
    }

    @Test func anAnswerRightUnderItsQuestionHasNoLineAndNoQuote() {
        #expect(Chat.shown([mail, Chat.message("a", .agent, run: "r2")], [Chat.run("r2", for: "mail", .done)]) == Shown(entries: ["mail", "a"], quotes: [:]))
    }

    @Test func aResultThatComesBackLateQuotesTheOldQuestionAndTheOldPlacePointsToIt() {
        let messages = [old, mail, Chat.message("a2", .agent, run: "r2"), Chat.message("a1", .agent, run: "r1"), Chat.message("a1b", .agent, run: "r1")]
        let shown = Chat.shown(messages, [Chat.run("r1", for: "old", .done, inBackground: true), Chat.run("r2", for: "mail", .done)])
        #expect(shown.entries == ["old", "[old:r1→a1b]", "mail", "a2", "a1", "a1b"])
        #expect(shown.quotes == ["a1": "old"])
    }

    @Test func anAnswerThatLandsAfterALateResultSaysWhichQuestionItIsFor() {
        let messages = [old, mail, Chat.message("a1", .agent, run: "r1"), Chat.message("a2", .agent, run: "r2")]
        let shown = Chat.shown(messages, [Chat.run("r1", for: "old", .done), Chat.run("r2", for: "mail", .done)])
        #expect(shown.quotes == ["a1": "old"])
    }

    @Test func failedAndStoppedJobsKeepTheirLineForeverAndADoneOneThatSaidNothingHasNone() {
        #expect(Chat.shown([old, mail], [Chat.run("r1", for: "old", Chat.broke), Chat.run("r2", for: "mail", .stopped)]).entries == ["old", "[old:r1]", "mail", "[mail:r2]"])
        #expect(Chat.shown([old, mail], [Chat.run("r1", for: "old", .done), Chat.run("r2", for: "mail", .done)]).entries == ["old", "mail"])
    }

    @Test func severalRoundsForOneQuestionShareOneLineAndTheOneWaitingForYouIsNeverHidden() {
        let first = Chat.run("r1", for: "old", .done)
        #expect(Chat.shown([old], [first, Chat.run("r1b", for: "old", Chat.step("x"))]).entries == ["old", "[old:r1b]"])
        #expect(Chat.shown([old], [Chat.run("r1", for: "old", .waiting), Chat.run("r1b", for: "old", Chat.step("x"))]).entries == ["old", "[old:r1]"])
        #expect(Chat.shown([old], [Chat.run("r1", for: "old", Chat.step("x")), Chat.run("r1b", for: "old", Chat.broke)]).entries == ["old", "[old:r1]"])
        #expect(Chat.shown([old], [first, Chat.run("r1b", for: "old", Chat.broke)]).entries == ["old", "[old:r1b]"])
    }

    private func joined(_ id: String, into job: String, run runId: String) -> ThreadRunSummary {
        ThreadRunSummary(runId: runId, revision: 2, status: "cancelled", progress: RoundProgress(messageId: id, forMessageId: id, receivedAt: Chat.start, line: .done, receipt: .init(kind: .joined, jobRunId: "r1", jobMessageId: job, heardAt: Chat.start)))
    }

    @Test("ADR 0418") func onceWordsJoinAJobItsLineAndItsAnswersFollowThemWithoutQuotingTheOldQuestion() {
        let pink = Chat.message("pink", .owner, run: "r2")
        let blue = Chat.message("blue", .owner, run: "r3")
        let working = Chat.run("r1", for: "old", Chat.step("在改配色"))
        #expect(Chat.shown([old, pink], [working, joined("pink", into: "old", run: "r2")]).entries == ["old", "pink", "[old:r1]"])
        #expect(Chat.shown([old, pink, blue], [working, joined("pink", into: "old", run: "r2"), joined("blue", into: "old", run: "r3")]).entries == ["old", "pink", "blue", "[old:r1]"])
        let done = Chat.shown([old, pink, Chat.message("result", .agent, run: "r1")], [Chat.run("r1", for: "old", .done), joined("pink", into: "old", run: "r2")])
        #expect(done.entries == ["old", "pink", "result"])
        #expect(done.quotes.isEmpty)
    }

    @Test("ADR 0418") func wordsThatDidNotJoinLeaveTheJobsLineWhereItWas() {
        let working = Chat.run("r1", for: "old", Chat.step("在写游戏页面"))
        let weather = ThreadRunSummary(runId: "r2", revision: 2, status: "completed", progress: RoundProgress(messageId: "mail", forMessageId: "mail", receivedAt: Chat.start, line: .done, receipt: .init(kind: .separate, jobRunId: "r1", jobMessageId: "old")))
        #expect(Chat.shown([old, mail, Chat.message("sunny", .agent, run: "r2")], [working, weather]).entries == ["old", "[old:r1]", "mail", "sunny"])
        let late = ThreadRunSummary(runId: "r2", revision: 2, status: "running", progress: RoundProgress(messageId: "mail", forMessageId: "mail", receivedAt: Chat.start, line: Chat.step("在加计分"), receipt: .init(kind: .joined, jobRunId: "r1", jobMessageId: "old", heardAt: Chat.start)))
        #expect(Chat.shown([old, Chat.message("made", .agent, run: "r1"), mail], [Chat.run("r1", for: "old", .done), late]).entries == ["old", "made", "mail", "[mail:r2]"])
    }

    @Test func aRoundWithoutAQuestionHasNoLineInTheChat() {
        let reminder = Chat.message("tip", .agent, run: "event")
        #expect(Chat.shown([mail, reminder], [Chat.run("event", for: nil, Chat.step("看邮件"))]) == Shown(entries: ["mail", "tip"], quotes: [:]))
        #expect(Chat.shown([mail], [ThreadRunSummary(runId: "r2", revision: 1, status: "running")]).entries == ["mail"])
        #expect(Chat.shown([mail], [Chat.run("r1", for: "gone", Chat.step("x"))]).entries == ["mail"])
    }

    @Test("[I-261223-ow8q] in any order, a line only ever follows its own question or that question's own words", arguments: 1...300)
    func anyOrder(seed: Int) throws {
        var random = Seeded(state: UInt64(seed))
        let count = Int.random(in: 1...7, using: &random)
        var waiting = (0..<count).map { Chat.message("q\($0)", .owner, run: "r\($0)") }
        var messages: [ThreadMessage] = []
        var asked: [Int] = []
        while !waiting.isEmpty || (Bool.random(using: &random) && messages.count < 30) {
            if !waiting.isEmpty, asked.isEmpty || Bool.random(using: &random) {
                messages.append(waiting.removeFirst())
                asked.append(asked.count)
            } else if let round = asked.randomElement(using: &random) {
                messages.append(Chat.message("a\(messages.count)", .agent, run: "r\(round)"))
            }
        }
        let lines: [ProcessLine] = [.queued, Chat.step("x"), .waiting, Chat.broke, .stopped, .done]
        let runs = (0..<count).map { Chat.run("r\($0)", for: "q\($0)", lines.randomElement(using: &random) ?? .done) }
        let page = TranscriptLayout.page(messages: messages, runs: runs)

        #expect(page.entries.compactMap { if case let .message(message) = $0 { message } else { nil } } == messages)
        var lineOf: [String: Int] = [:]
        for case let (position, .process(round)) in page.entries.enumerated() {
            #expect(lineOf.updateValue(position, forKey: round.messageId) == nil)
            guard case let .message(above) = try #require(position > 0 ? page.entries[position - 1] : nil) else {
                Issue.record("two lines in a row")
                return
            }
            #expect(above.messageId == round.messageId || above.runId == round.runId)
            #expect("r" + round.messageId.dropFirst() == round.runId)
        }
        for run in runs where run.progress?.line != .done { #expect(lineOf[try #require(run.progress?.forMessageId)] != nil) }

        var question: String?
        var previous: ThreadMessage?
        for message in messages {
            if message.role == .owner { question = message.messageId }
            if message.role == .agent {
                let own = "q" + (message.runId ?? "").dropFirst()
                let follows = previous?.role == .agent && previous?.runId == message.runId
                #expect(page.quotes[message.messageId] == (own == question || follows ? nil : own))
            }
            previous = message
        }
    }
}

private struct Seeded: RandomNumberGenerator {
    var state: UInt64

    mutating func next() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var mixed = state
        mixed = (mixed ^ (mixed >> 30)) &* 0xBF58_476D_1CE4_E5B9
        mixed = (mixed ^ (mixed >> 27)) &* 0x94D0_49BB_1331_11EB
        return mixed ^ (mixed >> 31)
    }
}
