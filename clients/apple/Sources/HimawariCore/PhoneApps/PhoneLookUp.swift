import Foundation

public struct PhoneStepDone: Codable, Sendable, Equatable {
    public enum Outcome: String, Codable, Sendable {
        case changed
        case nothingChanged = "nothing_changed"
        case noReply = "no_reply"
        case refused
    }

    public let note: String
    public let outcome: Outcome
    public let detail: String?

    private enum Key: String, CodingKey {
        case note, outcome, detail
    }

    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: Key.self)
        try values.encode(note, forKey: .note)
        try values.encode(outcome, forKey: .outcome)
        try values.encode(detail, forKey: .detail)
    }
}

public enum PhoneDecision: Sendable, Equatable {
    case steps([HandOrder], risky: [ScreenBox], note: String, last: LastStepResult?)
    case answer(String, last: LastStepResult?)
    case stuck(why: String, words: String, last: LastStepResult?)
}

public protocol PhoneEyes: Sendable {
    func next(on frame: any ScreenFrame, done: [PhoneStepDone]) async throws -> PhoneDecision
}

public enum PhoneEyesFailure: Error, Sendable, Equatable {
    case mayHoldSecrets
    case notUnderWay
    case unanswered
}

public struct PhoneLookUpReport: Sendable, Equatable {
    public enum Result: Sendable, Equatable {
        case answer(String)
        case stuck(why: String, words: String)
        case ended(PhoneErrandEnd)
    }

    public let result: Result
    public let steps: [String]
    public let end: PhoneErrandEnd
    public let looks: Int
    public let slowestLook: TimeInterval
    public let tally: PhoneErrandTally
}

extension PhoneLookUpReport {
    public init(ended end: PhoneErrandEnd, tally: PhoneErrandTally = PhoneErrandTally()) {
        self.init(result: .ended(end), steps: [], end: end, looks: 0, slowestLook: 0, tally: tally)
    }
}

public struct PhoneLookUp: Sendable {
    static let triesInARow = 3
    static let betweenTries: TimeInterval = 1.5
    static let stepsTold = 200
    static let stepsReported = 60

    private let errand: PhoneErrand
    private let eyes: any PhoneEyes
    private let time: any PhoneTime
    private let proven: Bool
    private let about: @Sendable (String) async -> Void

    public init(errand: PhoneErrand, eyes: any PhoneEyes, time: any PhoneTime, proven: Bool = false, about: @escaping @Sendable (String) async -> Void = { _ in }) {
        self.errand = errand
        self.eyes = eyes
        self.time = time
        self.proven = proven
        self.about = about
    }

    public func run(until deadline: TimeInterval) async -> PhoneLookUpReport {
        var done: [PhoneStepDone] = []
        var looks = 0
        var slowest: TimeInterval = 0
        let result: PhoneLookUpReport.Result
        do {
            var picture = try await errand.begin(proven: proven)
            var found: PhoneLookUpReport.Result?
            while found == nil {
                guard time.now < deadline else { throw await over(.outOfTime) }
                let began = time.now
                let decision = try await decide(on: picture.frame, done: done)
                looks += 1
                slowest = max(slowest, time.now - began)
                switch decision {
                case let .answer(words, last):
                    try await errand.judge(last)
                    found = .answer(words)
                case let .stuck(why, words, last):
                    try await errand.judge(last)
                    found = .stuck(why: why, words: words)
                case let .steps(steps, risky, note, last):
                    await about(note)
                    let outcome = try await errand.act(on: picture.id, steps: steps, riskyButtons: risky, after: last)
                    picture = outcome.picture
                    done.append(PhoneStepDone(note: note, outcome: Self.said(outcome), detail: outcome.refusal?.rawValue))
                    if done.count > Self.stepsTold { done.removeFirst() }
                }
            }
            await errand.stop(.finished)
            result = found ?? .ended(.noAnswer)
        } catch let stopped as PhoneErrandOver {
            result = .ended(stopped.end)
        } catch {
            await errand.stop(.noAnswer)
            result = .ended(await errand.end ?? .noAnswer)
        }
        return PhoneLookUpReport(
            result: result,
            steps: done.filter { $0.outcome != .refused }.suffix(Self.stepsReported).map(\.note),
            end: await errand.end ?? .finished,
            looks: looks,
            slowestLook: slowest,
            tally: await errand.tally
        )
    }

    private func decide(on frame: any ScreenFrame, done: [PhoneStepDone]) async throws -> PhoneDecision {
        let decision = await withTaskGroup(of: PhoneDecision?.self) { group in
            group.addTask { await ask(about: frame, done: done) }
            group.addTask {
                await errand.untilOver()
                return nil
            }
            let first = await group.next() ?? nil
            group.cancelAll()
            return first
        }
        if let end = await errand.end { throw PhoneErrandOver(end: end) }
        guard let decision else { throw await over(.noAnswer) }
        return decision
    }

    private func ask(about frame: any ScreenFrame, done: [PhoneStepDone]) async -> PhoneDecision? {
        for turn in 1 ... Self.triesInARow {
            do {
                return try await eyes.next(on: frame, done: done)
            } catch PhoneEyesFailure.mayHoldSecrets where turn == Self.triesInARow {
                await errand.stop(.notCovered)
            } catch PhoneEyesFailure.notUnderWay {
                await errand.stop(.outOfTime)
            } catch {
                if turn < Self.triesInARow { await time.pause(Self.betweenTries) }
            }
            if await errand.end != nil || Task.isCancelled { return nil }
        }
        return nil
    }

    private func over(_ end: PhoneErrandEnd) async -> PhoneErrandOver {
        await errand.stop(end)
        return PhoneErrandOver(end: await errand.end ?? end)
    }

    private static func said(_ outcome: PhoneStepsOutcome) -> PhoneStepDone.Outcome {
        if outcome.refusal != nil { return .refused }
        if outcome.unheard { return .noReply }
        return outcome.changed ? .changed : .nothingChanged
    }
}

public struct PhoneRouteHealth: Codable, Sendable, Equatable {
    public struct Proof: Codable, Sendable, Equatable {
        let at: Date
        let appVersion: String
        let boardVersion: String?
    }

    public private(set) var end: String?
    public private(set) var inARow = 0
    public private(set) var appVersion = ""
    private var proof: Proof?

    static let pausedAfter = 2
    static let provenFor: TimeInterval = 24 * 60 * 60
    private static let pathFaults: Set<PhoneErrandEnd> = [.boardGone, .handOffAim, .homeIgnored, .turnNotSeen, .noEffect, .typedWrong, .noPictures, .noAnswer, .notCovered]
    private static let handFaults: Set<PhoneErrandEnd> = [.boardGone, .touchNotFelt, .handOffAim, .homeIgnored, .turnNotSeen, .noEffect, .typedWrong, .noPictures]

    public init() {}

    public func isPaused(appVersion: String) -> Bool {
        inARow >= Self.pausedAfter && self.appVersion == appVersion
    }

    public func handIsProven(at moment: Date, appVersion: String, boardVersion: String?) -> Bool {
        guard let proof, proof.appVersion == appVersion, boardVersion == nil || proof.boardVersion == boardVersion else { return false }
        return (0 ..< Self.provenFor).contains(moment.timeIntervalSince(proof.at))
    }

    public mutating func note(_ report: PhoneLookUpReport, appVersion: String, boardVersion: String?, at moment: Date) {
        if Self.handFaults.contains(report.end) {
            proof = nil
        } else if report.tally.hits > 0 {
            proof = Proof(at: moment, appVersion: appVersion, boardVersion: boardVersion)
        }
        if report.end == .finished {
            (end, inARow, self.appVersion) = (nil, 0, "")
        } else if Self.pathFaults.contains(report.end) {
            inARow = end == report.end.rawValue && self.appVersion == appVersion ? inARow + 1 : 1
            end = report.end.rawValue
            self.appVersion = appVersion
        }
    }
}
