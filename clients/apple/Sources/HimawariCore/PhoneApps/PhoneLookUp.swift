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

public enum PhoneStepsWeight: Sendable, Equatable {
    case sameEveryTime
    case thisTimeOnly
    case changesSomething
}

public enum PhoneDecision: Sendable, Equatable {
    case steps([HandOrder], risky: [ScreenBox], note: String, last: LastStepResult?, weight: PhoneStepsWeight = .changesSomething)
    case follow(PhoneRoute, steps: Int, typed: [String], note: String, last: LastStepResult?)
    case answer(String, last: LastStepResult?)
    case stuck(why: String, words: String, last: LastStepResult?)
}

public struct PhoneLook: Sendable {
    public let decision: PhoneDecision
    public let words: [ScreenWord]

    public init(_ decision: PhoneDecision, words: [ScreenWord]) {
        self.decision = decision
        self.words = words
    }
}

public protocol PhoneEyes: Sendable {
    typealias Known = @Sendable ([ScreenWord]) async -> [PhoneRoute]

    func next(on frame: any ScreenFrame, done: [PhoneStepDone], known: @escaping Known) async throws -> PhoneLook
    func words(on frame: any ScreenFrame) async -> [ScreenWord]?
}

public struct PhoneLinkDoor: Sendable {
    let link: URL?
    let open: @Sendable (URL) async -> Bool

    public init(link: URL?, open: @escaping @Sendable (URL) async -> Bool) {
        self.link = link
        self.open = open
    }
}

public enum PhoneEyesFailure: Error, Sendable, Equatable {
    case mayHoldSecrets
    case notUnderWay
    case unanswered
}

public struct PhoneShortcuts: Codable, Sendable, Equatable {
    public enum Door: String, Codable, Sendable {
        case link
        case search
        case eyes
    }

    public internal(set) var door = Door.eyes
    public internal(set) var offered = 0
    public internal(set) var walked = 0
    public internal(set) var steps = 0
    public internal(set) var lost = 0
    public internal(set) var realigned = 0
    public internal(set) var outOfDate = 0

    public init() {}
}

public struct PhoneLookUpReport: Sendable, Equatable {
    public enum Result: Sendable, Equatable {
        case answer(String)
        case stuck(why: String, words: String)
        case ended(PhoneErrandEnd)
    }

    public let result: Result
    let done: [PhoneStepDone]
    public let end: PhoneErrandEnd
    public let looks: Int
    public let slowestLook: TimeInterval
    public let tally: PhoneErrandTally
    public let shortcuts: PhoneShortcuts
    public internal(set) var rounds = 1
}

extension PhoneLookUpReport {
    public static let readyToPay = "ready_to_pay"
    static let stepsReported = 60

    public var steps: [String] { done.filter { $0.outcome != .refused }.suffix(Self.stepsReported).map(\.note) }

    public init(ended end: PhoneErrandEnd, tally: PhoneErrandTally = PhoneErrandTally()) {
        self.init(result: .ended(end), done: [], end: end, looks: 0, slowestLook: 0, tally: tally, shortcuts: PhoneShortcuts())
    }

    func ended(_ end: PhoneErrandEnd) -> PhoneLookUpReport {
        PhoneLookUpReport(result: .ended(end), done: done, end: end, looks: looks, slowestLook: slowestLook, tally: tally, shortcuts: shortcuts)
    }

    var gotThere: Bool {
        switch result {
        case .answer: true
        case let .stuck(why, _): why == Self.readyToPay
        case .ended: false
        }
    }
}

public struct PhoneAppToOpen: Sendable {
    let name: String
    let note: String
    let door: PhoneLinkDoor

    public init(name: String, note: String, door: PhoneLinkDoor) {
        self.name = name
        self.note = note
        self.door = door
    }
}

public actor PhoneLookUp {
    static let triesInARow = 3
    static let betweenTries: TimeInterval = 1.5
    static let stepsTold = 200
    static let asksAgainAtMost = 2
    static let searchDown = HandOrder.swipe(from: ScreenSpot(x: 0.5, y: 0.35), to: ScreenSpot(x: 0.5, y: 0.77), seconds: 0.3)

    private let errand: PhoneErrand
    private let eyes: any PhoneEyes
    private let routes: PhoneRoutes
    private let app: PhoneAppToOpen
    private let time: any PhoneTime
    private let proven: Bool
    private let about: @Sendable (String) async -> Void

    private var done: [PhoneStepDone]
    private var shortcuts: PhoneShortcuts
    private var path = PhonePathBeingWalked()
    private var hostTried: String?
    private var looks: Int
    private var slowest: TimeInterval
    private var unseenInARow = 0

    public init(
        errand: PhoneErrand,
        eyes: any PhoneEyes,
        routes: PhoneRoutes,
        app: PhoneAppToOpen,
        time: any PhoneTime,
        proven: Bool = false,
        after earlier: PhoneLookUpReport? = nil,
        about: @escaping @Sendable (String) async -> Void = { _ in }
    ) {
        self.errand = errand
        self.eyes = eyes
        self.routes = routes
        self.app = app
        self.time = time
        self.proven = proven
        self.about = about
        done = earlier?.done ?? []
        shortcuts = earlier?.shortcuts ?? PhoneShortcuts()
        looks = earlier?.looks ?? 0
        slowest = earlier?.slowestLook ?? 0
    }

    public func run(until deadline: TimeInterval) async -> PhoneLookUpReport {
        let result: PhoneLookUpReport.Result
        do {
            var picture = try await openTheApp()
            var found: PhoneLookUpReport.Result?
            while found == nil {
                guard time.now < deadline else { throw await over(.outOfTime) }
                while await errand.lostSight { picture = try await seeAgain() }
                let (look, seen) = try await decide(on: picture)
                picture = seen
                await noteTheDoor(look.decision)
                switch look.decision {
                case let .answer(words, last):
                    try await errand.judge(last)
                    found = .answer(words)
                case let .stuck(why, words, last):
                    try await errand.judge(last)
                    found = .stuck(why: why, words: words)
                case let .steps(steps, risky, note, last, weight):
                    await about(note)
                    picture = try await take(steps, risky: risky, note: note, last: last, weight: weight, on: picture, words: look.words)
                case let .follow(route, steps, typed, note, last):
                    await about(note)
                    picture = try await walk(route, steps: steps, typed: typed, note: note, last: last, from: picture)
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
        let report = PhoneLookUpReport(
            result: result,
            done: done,
            end: await errand.end ?? .finished,
            looks: looks,
            slowestLook: slowest,
            tally: await errand.tally,
            shortcuts: shortcuts
        )
        if report.gotThere { await routes.keep(path.routes(at: Date())) }
        return report
    }

    private func openTheApp() async throws -> PhonePicture {
        if proven, let opened = try await openByLink() { return opened }
        let home = try await errand.begin(proven: proven)
        return try await openBySearch(from: home)
    }

    private func openByLink() async throws -> PhonePicture? {
        let known = await routes.knownHost.flatMap { URL(string: "https://\($0)/") }
        for link in [app.door.link, known].compactMap({ $0 }) where Self.isPlainWebLink(link) {
            guard await app.door.open(link) else { continue }
            guard let picture = try await errand.beginElsewhere() else { return nil }
            hostTried = link.host
            shortcuts.door = .link
            remember(PhoneStepDone(note: app.note, outcome: .changed, detail: nil))
            return picture
        }
        return nil
    }

    static func isPlainWebLink(_ link: URL) -> Bool {
        link.scheme == "https" && link.host?.isEmpty == false && link.user == nil && link.password == nil && link.port == nil
    }

    private func openBySearch(from home: PhonePicture) async throws -> PhonePicture {
        guard let name = PhoneErrand.typing(app.name) else { return home }
        let pulled = try await errand.act(on: home.id, steps: [Self.searchDown], riskyButtons: [], movingOn: true)
        guard pulled.isWhole else { return pulled.picture }
        let typed = try await errand.act(on: pulled.picture.id, steps: name, riskyButtons: [], after: .worked, movingOn: true)
        guard typed.isWhole, let words = await eyes.words(on: typed.picture.frame), let spot = Self.topmost(app.name, in: words) else { return typed.picture }
        let opened = try await errand.act(on: typed.picture.id, steps: [.tap(spot)], riskyButtons: [], after: .worked)
        guard opened.isWhole else { return opened.picture }
        shortcuts.door = .search
        remember(PhoneStepDone(note: app.note, outcome: .changed, detail: nil))
        return opened.picture
    }

    private func seeAgain() async throws -> PhonePicture {
        path.breakOff()
        unseenInARow += 1
        guard unseenInARow < PhoneErrand.ineffectiveInARow else { throw await over(.noEffect) }
        return try await openBySearch(from: try await errand.seeAgain())
    }

    private static func topmost(_ name: String, in words: [ScreenWord]) -> ScreenSpot? {
        words.filter { $0.plain == ScreenWord.plain(name) }.min { $0.box.top < $1.box.top }?.middle
    }

    private func noteTheDoor(_ decision: PhoneDecision) async {
        guard let host = hostTried else { return }
        hostTried = nil
        if case let .steps(steps, _, _, _, _) = decision, steps.first == .home {
            await routes.opened(through: host, worked: false)
        } else {
            await routes.opened(through: host, worked: true)
        }
    }

    private func take(_ steps: [HandOrder], risky: [ScreenBox], note: String, last: LastStepResult?, weight: PhoneStepsWeight, on picture: PhonePicture, words: [ScreenWord]) async throws -> PhonePicture {
        var planned = picture
        var orders = steps
        var outcome = try await errand.act(on: planned.id, steps: orders, riskyButtons: risky, after: last)
        if weight != .changesSomething, let moved = await realign(steps, risky: risky, words: words, on: picture, after: outcome) {
            planned = outcome.picture
            orders = moved.steps
            outcome = try await errand.act(on: planned.id, steps: orders, riskyButtons: moved.risky)
            if outcome.done > 0 { shortcuts.realigned += 1 }
        }
        if outcome.isWhole { unseenInARow = 0 }
        remember(PhoneStepDone(note: note, outcome: Self.said(outcome), detail: outcome.refusal?.rawValue))
        if weight == .sameEveryTime, outcome.isWhole, outcome.done == orders.count, orders == steps,
           let walked = await routes.steps(orders, before: outcome.before, words: words) {
            path.add(walked)
        } else {
            path.breakOff()
        }
        return outcome.picture
    }

    private func realign(_ steps: [HandOrder], risky: [ScreenBox], words: [ScreenWord], on picture: PhonePicture, after outcome: PhoneStepsOutcome) async -> (steps: [HandOrder], risky: [ScreenBox])? {
        guard steps.count == 1, outcome.done == 0, outcome.refusal == .screenChanged || outcome.refusal == .targetChanged else { return nil }
        let spot: ScreenSpot
        switch steps[0] {
        case let .tap(aim), let .hold(aim, _): spot = aim
        case .swipe, .type, .enter, .home: return nil
        }
        let landmark = await routes.landmark(at: spot, on: picture.frame.shades, words: words)
        guard landmark.word != nil, let now = await eyes.words(on: outcome.picture.frame),
              let found = await routes.find(landmark, on: outcome.picture.frame.shades, words: now) else { return nil }
        let order: HandOrder
        if case let .hold(_, seconds) = steps[0] { order = .hold(found, seconds: seconds) } else { order = .tap(found) }
        return ([order], risky + risky.compactMap { $0.moved(x: found.x - spot.x, y: found.y - spot.y) })
    }

    private func walk(_ route: PhoneRoute, steps count: Int, typed: [String], note: String, last: LastStepResult?, from picture: PhonePicture) async throws -> PhonePicture {
        shortcuts.walked += 1
        var picture = picture
        var texts = typed[...]
        var justTyped = ""
        var walked: [PhoneRoute.Step] = []
        var result = last
        for step in route.steps.prefix(count) {
            if step.move == .type { justTyped = texts.popFirst() ?? "" }
            guard let orders = await orders(for: step, typed: justTyped, on: picture) else { break }
            let outcome = try await errand.act(on: picture.id, steps: orders, riskyButtons: [], after: result, movingOn: walked.count < count - 1)
            picture = outcome.picture
            result = .worked
            guard outcome.isWhole else { break }
            walked.append(step)
        }
        let whole = walked.count == count
        if whole { unseenInARow = 0 }
        shortcuts.steps += walked.count
        if !whole {
            shortcuts.lost += 1
            await errand.noteRefusal(.pathChanged)
        }
        await routes.walked(route, whole: whole, at: Date())
        remember(PhoneStepDone(note: note, outcome: walked.isEmpty ? .refused : .changed, detail: whole ? nil : PhoneRefusal.pathChanged.rawValue))
        path.add(walked)
        if !whole { path.breakOff() }
        return picture
    }

    private func orders(for step: PhoneRoute.Step, typed: String, on picture: PhonePicture) async -> [HandOrder]? {
        let shades = picture.frame.shades
        switch step.move {
        case .tap:
            return await place(of: step, on: picture).map { [.tap($0)] }
        case let .hold(seconds):
            return await place(of: step, on: picture).map { [.hold($0, seconds: seconds)] }
        case let .swipe(fromX, fromY, toX, toY, seconds):
            guard await routes.isStillThatPage(step, on: shades) else { return nil }
            return [.swipe(from: ScreenSpot(x: fromX, y: fromY), to: ScreenSpot(x: toX, y: toY), seconds: seconds)]
        case .type:
            return await routes.isStillThatPage(step, on: shades) ? PhoneErrand.typing(typed) : nil
        case .enter:
            if await routes.mayEnter(step, on: shades) { return [.enter] }
            guard !typed.isEmpty, let words = await eyes.words(on: picture.frame) else { return nil }
            return await routes.mayEnter(step, typed: typed, words: words) ? [.enter] : nil
        }
    }

    private func place(of step: PhoneRoute.Step, on picture: PhonePicture) async -> ScreenSpot? {
        guard let landmark = step.landmark else { return nil }
        if await routes.standsStill(step, on: picture.frame.shades) { return landmark.spot }
        guard let words = await eyes.words(on: picture.frame) else { return nil }
        return await routes.find(landmark, on: picture.frame.shades, words: words)
    }

    private func remember(_ step: PhoneStepDone) {
        done.append(step)
        if done.count > Self.stepsTold { done.removeFirst() }
    }

    private enum Heard: Sendable {
        case look(PhoneLook)
        case nothing
        case outOfDate
    }

    private func decide(on picture: PhonePicture) async throws -> (PhoneLook, PhonePicture) {
        var picture = picture
        for turn in 0 ... Self.asksAgainAtMost {
            let began = time.now
            let heard = await listen(to: picture, mayBecomeOutOfDate: turn < Self.asksAgainAtMost)
            if let end = await errand.end { throw PhoneErrandOver(end: end) }
            looks += 1
            slowest = max(slowest, time.now - began)
            switch heard {
            case let .look(look): return (look, picture)
            case .nothing: throw await over(.noAnswer)
            case .outOfDate:
                shortcuts.outOfDate += 1
                picture = try await errand.look()
            }
        }
        throw await over(.noAnswer)
    }

    private func listen(to picture: PhonePicture, mayBecomeOutOfDate: Bool) async -> Heard {
        let told = done
        return await withTaskGroup(of: Heard.self) { group in
            group.addTask { await self.ask(about: picture.frame, done: told).map(Heard.look) ?? .nothing }
            group.addTask { [errand] in
                await errand.untilOver()
                return .nothing
            }
            if mayBecomeOutOfDate {
                group.addTask { [errand] in
                    await errand.untilPictureIsOutOfDate()
                    return .outOfDate
                }
            }
            let first = await group.next() ?? .nothing
            group.cancelAll()
            return first
        }
    }

    private func ask(about frame: any ScreenFrame, done: [PhoneStepDone]) async -> PhoneLook? {
        for turn in 1 ... Self.triesInARow {
            do {
                return try await eyes.next(on: frame, done: done) { [weak self] words in
                    await self?.offer(on: frame, words: words) ?? []
                }
            } catch PhoneEyesFailure.mayHoldSecrets where turn == Self.triesInARow && !Task.isCancelled {
                await errand.stop(.notCovered)
            } catch PhoneEyesFailure.notUnderWay {
                await errand.stop(.outOfTime)
            } catch {
                if turn < Self.triesInARow, !Task.isCancelled { await time.pause(Self.betweenTries) }
            }
            if await errand.end != nil || Task.isCancelled { return nil }
        }
        return nil
    }

    private func offer(on frame: any ScreenFrame, words: [ScreenWord]) async -> [PhoneRoute] {
        let known = await routes.startingHere(on: frame.shades, words: words)
        shortcuts.offered = max(shortcuts.offered, known.count)
        return known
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
