import Foundation
import Testing
@testable import HimawariCore

struct Shown: Equatable {
    let entries: [String]
    let quotes: [String: String]
}

enum Chat {
    static let start = Date(timeIntervalSince1970: 1_800_000_000)

    static func message(_ id: String, _ role: MessageRole, run: String? = nil, _ sequence: Int = 0, below: Bool? = nil) -> ThreadMessage {
        ThreadMessage(messageId: id, sequence: sequence, role: role, contentRef: "ref-\(id)", status: .committed, turnId: nil, runId: run, committedAt: "2026-12-23T02:00:00Z", answersBelow: below)
    }

    static func run(_ id: String, for question: String?, _ line: ProcessLine, inBackground: Bool = false, received second: TimeInterval = 0, foldedInto: String? = nil, below: Bool? = nil) -> ThreadRunSummary {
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
            progress: RoundProgress(messageId: question, forMessageId: question, receivedAt: start.addingTimeInterval(second), inBackground: inBackground, line: line, foldedInto: foldedInto, answer: below.map { .init(below: $0, startedAt: start) })
        )
    }

    static func step(_ text: String) -> ProcessLine {
        .working(.init(activity: .step, text: text, icon: "world", startedAt: start))
    }

    static let broke = ProcessLine.failed(RunFailure(reasonCode: "PI_MODEL_UNAVAILABLE", triedAgain: false))

    static func shown(_ messages: [ThreadMessage], _ runs: [ThreadRunSummary], writing: [String] = []) -> Shown {
        let page = TranscriptLayout.page(messages: messages, runs: runs, writing: writing)
        return Shown(entries: page.entries.map { entry in
            switch entry {
            case let .message(message): message.messageId
            case let .process(round): "[\(round.messageId):\(round.runId)\(pointer(round.answeredBelow))]"
            case let .writing(runId): "~\(runId)"
            }
        }, quotes: page.quotes)
    }

    private static func pointer(_ below: TranscriptLayout.AnsweredBelow?) -> String {
        switch below {
        case let .said(messageId): "→\(messageId)"
        case let .writing(runId): "→~\(runId)"
        case nil: ""
        }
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

    @Test("ADR 0430") func bothAnswersOf20261230StandUnderTheirOwnQuestions() {
        let where_ = Chat.message("where", .owner, run: "r1")
        let health = Chat.message("health", .owner, run: "r2")
        let runs = [Chat.run("r1", for: "where", .done), Chat.run("r2", for: "health", .done)]
        for below in [nil, false] as [Bool?] {
            let shown = Chat.shown([where_, health, Chat.message("a1", .agent, run: "r1", below: below), Chat.message("a2", .agent, run: "r2", below: below)], runs)
            #expect(shown == Shown(entries: ["where", "a1", "health", "a2"], quotes: [:]))
        }
    }

    @Test("ADR 0430") func whatTheServerDecidedHoldsWhateverOrderTheAnswersWereStoredIn() {
        let messages = [old, mail, Chat.message("a2", .agent, run: "r2", below: false), Chat.message("a1", .agent, run: "r1", below: false)]
        let runs = [Chat.run("r1", for: "old", .done), Chat.run("r2", for: "mail", .done)]
        #expect(Chat.shown(messages, runs) == Shown(entries: ["old", "a1", "mail", "a2"], quotes: [:]))
    }

    @Test("ADR 0430") func anAnswerBeingWrittenStandsWhereItWillStay() {
        let answering = ProcessLine.working(.init(activity: .answering, startedAt: Chat.start))
        let both = [Chat.run("r1", for: "old", answering), Chat.run("r2", for: "mail", answering)]
        #expect(Chat.shown([old, mail], both, writing: ["r1", "r2"]) == Shown(entries: ["old", "~r1", "[old:r1]", "mail", "~r2", "[mail:r2]"], quotes: [:]))

        let messages = [old, mail, Chat.message("a2", .agent, run: "r2")]
        let done = Chat.run("r2", for: "mail", .done)
        let late = Chat.shown(messages, [Chat.run("r1", for: "old", answering, below: true), done], writing: ["r1"])
        #expect(late == Shown(entries: ["old", "[old:r1→~r1]", "mail", "a2", "~r1"], quotes: ["r1": "old"]))
        #expect(Chat.shown(messages, [Chat.run("r1", for: "old", answering), done], writing: ["r1"]) == late)
        let begunBefore = Chat.shown(messages, [Chat.run("r1", for: "old", answering, below: false), done], writing: ["r1"])
        #expect(begunBefore == Shown(entries: ["old", "~r1", "[old:r1]", "mail", "a2"], quotes: [:]))
    }

    @Test("ADR 0430") func severalMessagesAnsweredTogetherAreOneMatterAndTheAnswerFollowsTheLast() {
        let more = Chat.message("more", .owner, run: "r2")
        let runs = [Chat.run("r1", for: "old", .done), Chat.run("r2", for: "more", .done, foldedInto: "old")]
        #expect(Chat.shown([old, more, Chat.message("a", .agent, run: "r1")], runs) == Shown(entries: ["old", "more", "a"], quotes: [:]))
        let failed = [Chat.run("r1", for: "old", Chat.broke), Chat.run("r2", for: "more", .done, foldedInto: "old")]
        #expect(Chat.shown([old, more], failed).entries == ["old", "more", "[old:r1]"])
    }

    @Test("ADR 0430") func aNoteAboutChangedFilesGoesWithTheAnswerOfItsRound() {
        var note = Chat.message("note", .system, run: "r1")
        note.files = [MessageFile(fileId: "f", name: "a.md", kind: .document, mediaType: "text/markdown", sizeBytes: 1, version: 2)]
        let messages = [old, mail, Chat.message("a1", .agent, run: "r1"), Chat.message("a2", .agent, run: "r2"), note]
        let runs = [Chat.run("r1", for: "old", .done), Chat.run("r2", for: "mail", .done)]
        #expect(Chat.shown(messages, runs).entries == ["old", "a1", "note", "mail", "a2"])
    }

    @Test("ADR 0430") func wordsFromACallCountAsAnsweredSoAnEarlierJobComesBackBelowThem() {
        let messages = [old, Chat.message("said", .owner), Chat.message("spoken", .agent), Chat.message("a1", .agent, run: "r1")]
        let shown = Chat.shown(messages, [Chat.run("r1", for: "old", .done)])
        #expect(shown == Shown(entries: ["old", "[old:r1→a1]", "said", "spoken", "a1"], quotes: ["a1": "old"]))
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

    @Test("[I-261223-ow8q] in any order, an answer is under its own question or below everything with that question quoted", arguments: 1...300)
    func anyOrder(seed: Int) throws {
        var random = Seeded(state: UInt64(seed))
        let count = Int.random(in: 1...7, using: &random)
        var waiting = (0..<count).map { Chat.message("q\($0)", .owner, run: "r\($0)") }
        var messages: [ThreadMessage] = []
        var asked: [Int] = []
        var latestAnswered = -1
        var below: Set<String> = []
        while !waiting.isEmpty || (Bool.random(using: &random) && messages.count < 30) {
            if !waiting.isEmpty, asked.isEmpty || Bool.random(using: &random) {
                messages.append(waiting.removeFirst())
                asked.append(asked.count)
            } else if let round = asked.randomElement(using: &random) {
                let id = "a\(messages.count)"
                if latestAnswered > round { below.insert(id) }
                latestAnswered = max(latestAnswered, round)
                messages.append(Chat.message(id, .agent, run: "r\(round)", below: Bool.random(using: &random) ? below.contains(id) : nil))
            }
        }
        let lines: [ProcessLine] = [.queued, Chat.step("x"), .waiting, Chat.broke, .stopped, .done]
        let runs = (0..<count).map { Chat.run("r\($0)", for: "q\($0)", lines.randomElement(using: &random) ?? .done) }
        let page = TranscriptLayout.page(messages: messages, runs: runs)

        let shown = page.entries.compactMap { if case let .message(message) = $0 { message } else { nil } }
        #expect(shown.map(\.messageId).sorted() == messages.map(\.messageId).sorted())
        #expect(shown.filter { $0.role == .owner } == messages.filter { $0.role == .owner })
        #expect(shown.filter { below.contains($0.messageId) } == messages.filter { below.contains($0.messageId) })
        #expect(page.matters.count == page.entries.count)

        var question: String?
        var previousBelow: String?
        var lines_: Set<String> = []
        for entry in page.entries {
            switch entry {
            case let .message(message) where message.role == .owner:
                question = message.messageId
                previousBelow = nil
            case let .message(message):
                let own = "q" + (message.runId ?? "").dropFirst()
                if below.contains(message.messageId) {
                    #expect(page.quotes[message.messageId] == (previousBelow == own ? nil : own))
                    previousBelow = own
                    question = nil
                } else {
                    #expect(question == own)
                    #expect(page.quotes[message.messageId] == nil)
                }
            case let .process(round):
                #expect(question == round.messageId)
                #expect(lines_.insert(round.messageId).inserted)
            case .writing:
                Issue.record("nothing is being written")
            }
        }
        for run in runs where run.progress?.line != .done { #expect(lines_.contains(try #require(run.progress?.forMessageId))) }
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
