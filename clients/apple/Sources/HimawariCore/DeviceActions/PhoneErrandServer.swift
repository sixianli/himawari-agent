import Foundation

public protocol PhoneErrandServer: Sendable {
    func secrets(in lines: [PictureLine], width: Int, height: Int) async throws -> [PictureArea]
    func phoneErrandStep(_ actionId: String, picture: Data, width: Int, height: Int, words: [PictureLine], done: [PhoneStepDone], routes: [PhoneRoute]) async throws -> PhoneDecision
    func keepPhoneErrandNumbers(_ actionId: String, _ numbers: PhoneErrandNumbers) async throws
}

public struct PhoneErrandStartNumbers: Encodable, Sendable, Equatable {
    public let touches: Int
    public let offBy: Int?
    public let homes: Int
    public let left: Bool
    public let turns: Int
    public let pictures: Int
    public let mostChanged: Int?

    init(_ start: PhoneErrandStart) {
        touches = start.touches
        offBy = start.offBy.map { Int($0.rounded()) }
        homes = start.homes
        left = start.left
        turns = start.turns
        pictures = start.pictures
        mostChanged = start.mostChanged.map { Int(($0 * 1000).rounded()) }
    }

    private enum Key: String, CodingKey {
        case touches, offBy, homes, left, turns, pictures, mostChanged
    }

    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: Key.self)
        try values.encode(touches, forKey: .touches)
        try values.encode(offBy, forKey: .offBy)
        try values.encode(homes, forKey: .homes)
        try values.encode(left, forKey: .left)
        try values.encode(turns, forKey: .turns)
        try values.encode(pictures, forKey: .pictures)
        try values.encode(mostChanged, forKey: .mostChanged)
    }
}

public struct PhoneErrandScreenNumbers: Encodable, Sendable, Equatable {
    public let rounds: Int
    public let slowestArrivalMs: Int
    public let stillNotices: Int
    public let unseenTouches: Int
}

public struct PhoneErrandNumbers: Encodable, Sendable, Equatable {
    public let end: String
    public let appVersion: String
    public let boardVersion: String?
    public let looks: Int
    public let taps: Int
    public let hits: Int
    public let unheard: Int
    public let slowestTapMs: Int
    public let slowestLookMs: Int
    public let longestPictureGapMs: Int
    public let refusals: [String: Int]
    public let trouble: PhoneHandTrouble?
    public let start: PhoneErrandStartNumbers
    public let card: String?
    public let times: [String: Int]?
    public let sharing: PhoneErrandSharingNumbers?
    public let shortcuts: PhoneShortcuts
    public let screen: PhoneErrandScreenNumbers

    public init(
        _ report: PhoneLookUpReport,
        appVersion: String,
        boardVersion: String?,
        trouble: PhoneHandTrouble? = nil,
        card: PhoneErrandCardNews? = nil,
        times: PhoneErrandTimes? = nil,
        sharing: PhoneErrandSharingNumbers? = nil
    ) {
        self.times = times?.milliseconds
        self.sharing = sharing
        shortcuts = report.shortcuts
        screen = PhoneErrandScreenNumbers(
            rounds: report.rounds,
            slowestArrivalMs: Self.milliseconds(report.tally.slowestArrival),
            stillNotices: report.tally.stillNotices,
            unseenTouches: report.tally.unseenTouches
        )
        self.trouble = trouble
        self.card = card?.told
        start = PhoneErrandStartNumbers(report.tally.start)
        end = report.end.rawValue
        self.appVersion = appVersion
        self.boardVersion = boardVersion
        looks = report.looks
        taps = report.tally.taps
        hits = report.tally.hits
        unheard = report.tally.unheard
        slowestTapMs = Self.milliseconds(report.tally.slowest)
        slowestLookMs = Self.milliseconds(report.slowestLook)
        longestPictureGapMs = Self.milliseconds(report.tally.longestPictureGap)
        refusals = report.tally.refusals.reduce(into: [:]) { $0[$1.key.rawValue] = $1.value }
    }

    private static func milliseconds(_ seconds: TimeInterval) -> Int { Int((max(0, seconds) * 1000).rounded()) }

    private enum Key: String, CodingKey {
        case end, appVersion, boardVersion, looks, taps, hits, unheard, slowestTapMs, slowestLookMs, longestPictureGapMs, refusals, why, fault, start, card, times, sharing, shortcuts, screen
    }

    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: Key.self)
        try values.encode(end, forKey: .end)
        try values.encode(appVersion, forKey: .appVersion)
        try values.encode(boardVersion, forKey: .boardVersion)
        try values.encode(looks, forKey: .looks)
        try values.encode(taps, forKey: .taps)
        try values.encode(hits, forKey: .hits)
        try values.encode(unheard, forKey: .unheard)
        try values.encode(slowestTapMs, forKey: .slowestTapMs)
        try values.encode(slowestLookMs, forKey: .slowestLookMs)
        try values.encode(longestPictureGapMs, forKey: .longestPictureGapMs)
        try values.encode(refusals, forKey: .refusals)
        try values.encodeIfPresent(trouble?.problem.rawValue, forKey: .why)
        try values.encodeIfPresent(trouble?.fault, forKey: .fault)
        try values.encode(start, forKey: .start)
        try values.encodeIfPresent(card, forKey: .card)
        try values.encodeIfPresent(times, forKey: .times)
        try values.encodeIfPresent(sharing, forKey: .sharing)
        try values.encode(shortcuts, forKey: .shortcuts)
        try values.encode(screen, forKey: .screen)
    }
}

public struct PhoneErrandEyes: PhoneEyes {
    public typealias Develop = @Sendable (any ScreenFrame) async -> (any LivePicture)?

    static let mostWords = 600
    static let longestWord = 300

    private let actionId: String
    private let server: any PhoneErrandServer
    private let times: PhoneErrandTimes
    private let develop: Develop

    public init(actionId: String, server: any PhoneErrandServer, times: PhoneErrandTimes = PhoneErrandTimes(), develop: @escaping Develop) {
        self.actionId = actionId
        self.server = server
        self.times = times
        self.develop = develop
    }

    public func words(on frame: any ScreenFrame) async -> [ScreenWord]? {
        let clock = ContinuousClock()
        let began = clock.now
        defer { times.add(.words, (clock.now - began) / .seconds(1)) }
        guard let picture = await develop(frame), let words = try? await picture.readWords() else { return nil }
        return Self.placed(words, width: picture.width, height: picture.height)
    }

    private static func placed(_ words: [PictureLine], width: Int, height: Int) -> [ScreenWord] {
        words.map {
            ScreenWord(text: $0.text, box: ScreenBox(
                left: Double($0.x) / Double(width),
                top: Double($0.y) / Double(height),
                right: Double($0.x + $0.width) / Double(width),
                bottom: Double($0.y + $0.height) / Double(height)
            ))
        }
    }

    public func next(on frame: any ScreenFrame, done: [PhoneStepDone], known: @escaping Known) async throws -> PhoneLook {
        let clock = ContinuousClock()
        var since = clock.now
        func spent(_ part: PhoneErrandTimes.Part) {
            let now = clock.now
            times.add(part, (now - since) / .seconds(1))
            since = now
        }
        guard let picture = await develop(frame) else { throw PhoneEyesFailure.mayHoldSecrets }
        let words: [PictureLine]
        let secrets: [PictureArea]
        let jpeg: Data
        do {
            words = try await picture.readWords()
            spent(.words)
            secrets = words.isEmpty ? [] : try await server.secrets(in: words, width: picture.width, height: picture.height)
            jpeg = try picture.jpeg(covering: secrets)
            spent(.cover)
        } catch {
            throw PhoneEyesFailure.mayHoldSecrets
        }
        let shown = words.filter { word in !secrets.contains { Self.touch(word, $0) } }.prefix(Self.mostWords).map {
            PictureLine(text: String($0.text.prefix(Self.longestWord)), x: $0.x, y: $0.y, width: $0.width, height: $0.height)
        }
        let seen = Self.placed(shown, width: picture.width, height: picture.height)
        let routes = await known(seen)
        defer { spent(.ask) }
        return PhoneLook(try await server.phoneErrandStep(actionId, picture: jpeg, width: picture.width, height: picture.height, words: shown, done: done, routes: routes), words: seen)
    }

    private static func touch(_ word: PictureLine, _ area: PictureArea) -> Bool {
        word.x < area.x + area.width && area.x < word.x + word.width && word.y < area.y + area.height && area.y < word.y + word.height
    }
}

private struct PhoneDecisionReply: Decodable {
    struct Move: Decodable {
        let `do`: String
        let at: [Double]?
        let from: [Double]?
        let to: [Double]?
        let seconds: Double?
        let text: String?
    }

    static let swipeSeconds = 0.3

    let kind: String
    let last: String
    let risky: [[Double]]?
    let steps: [Move]?
    let note: String?
    let answer: String?
    let why: String?
    let words: String?
    let weight: String?
    let route: Int?
    let count: Int?
    let typed: [String]?

    func decision(among routes: [PhoneRoute]) throws -> PhoneDecision {
        let result = LastStepResult(rawValue: last)
        switch kind {
        case "answer":
            return .answer(try Self.told(answer), last: result)
        case "stuck":
            return .stuck(why: try Self.told(why), words: try Self.told(words), last: result)
        case "steps":
            let boxes = try (risky ?? []).map { box in
                guard box.count == 4 else { throw DeviceAPIError.invalidResponse }
                return ScreenBox(left: box[0], top: box[1], right: box[2], bottom: box[3])
            }
            return .steps(try (steps ?? []).flatMap(Self.orders), risky: boxes, note: try Self.told(note), last: result, weight: heaviness)
        case "follow":
            let (route, count) = (try Self.told(route), try Self.told(count))
            guard routes.indices.contains(route), (1 ... routes[route].steps.count).contains(count) else { throw DeviceAPIError.invalidResponse }
            return .follow(routes[route], steps: count, typed: typed ?? [], note: try Self.told(note), last: result)
        default:
            throw DeviceAPIError.invalidResponse
        }
    }

    private var heaviness: PhoneStepsWeight {
        switch weight {
        case "same_every_time": .sameEveryTime
        case "this_time_only": .thisTimeOnly
        default: .changesSomething
        }
    }

    private static func orders(_ move: Move) throws -> [HandOrder] {
        switch move.do {
        case "tap": return [.tap(try spot(move.at))]
        case "hold": return [.hold(try spot(move.at), seconds: try told(move.seconds))]
        case "swipe": return [.swipe(from: try spot(move.from), to: try spot(move.to), seconds: swipeSeconds)]
        case "type": return try told(PhoneErrand.typing(try told(move.text)))
        case "enter": return [.enter]
        case "home": return [.home]
        default: throw DeviceAPIError.invalidResponse
        }
    }

    private static func spot(_ place: [Double]?) throws -> ScreenSpot {
        guard let place, place.count == 2 else { throw DeviceAPIError.invalidResponse }
        return ScreenSpot(x: place[0], y: place[1])
    }

    private static func told<Value>(_ value: Value?) throws -> Value {
        guard let value else { throw DeviceAPIError.invalidResponse }
        return value
    }
}

extension DeviceAPI: PhoneErrandServer {
    private static let stepSeconds: TimeInterval = 120

    private struct Step: Encodable {
        struct View: Encodable {
            let width: Int
            let height: Int
            let words: [PictureLine]
            let done: [PhoneStepDone]
            let routes: [[RouteStep]]?
        }

        struct RouteStep: Encodable {
            let `do`: String
            let text: String?
            let at: [Double]?

            init(_ step: PhoneRoute.Step) {
                text = step.landmark?.word
                at = step.landmark.map { [$0.spot.x, $0.spot.y] }
                switch step.move {
                case .tap: self.do = "tap"
                case .hold: self.do = "hold"
                case .swipe: self.do = "swipe"
                case .type: self.do = "type"
                case .enter: self.do = "enter"
                }
            }
        }

        let actionId: String
        let picture: Data
        let view: View
    }

    private struct Numbers: Encodable {
        let actionId: String
        let numbers: PhoneErrandNumbers
    }

    public func phoneErrandStep(_ actionId: String, picture: Data, width: Int, height: Int, words: [PictureLine], done: [PhoneStepDone], routes: [PhoneRoute]) async throws -> PhoneDecision {
        let step = Step(actionId: actionId, picture: picture, view: Step.View(
            width: width,
            height: height,
            words: words,
            done: done,
            routes: routes.isEmpty ? nil : routes.map { $0.steps.map(Step.RouteStep.init) }
        ))
        let data: Data
        do {
            data = try await http.send(DeviceRequest(method: "POST", path: "actions/phone-errand/step", body: try JSONEncoder().encode(step), idleTimeout: Self.stepSeconds))
        } catch let error as DeviceAPIError {
            throw error.code == "PHONE_ERRAND_NOT_UNDER_WAY" ? PhoneEyesFailure.notUnderWay : PhoneEyesFailure.unanswered
        }
        return try decode(PhoneDecisionReply.self, data).decision(among: routes)
    }

    public func keepPhoneErrandNumbers(_ actionId: String, _ numbers: PhoneErrandNumbers) async throws {
        _ = try await http.send(DeviceRequest(method: "POST", path: "actions/phone-errand/numbers", body: try JSONEncoder().encode(Numbers(actionId: actionId, numbers: numbers))))
    }
}

public struct PhoneErrandTask: Sendable, Equatable {
    public let id: String
    public let app: String
    public let goal: String
    public let minutes: Int
    public let again: Bool
    public let link: URL?
    public let expiry: Date

    public init(_ delivery: DeviceActionDelivery) throws {
        id = delivery.id
        app = try delivery.args.string("app")
        goal = try delivery.args.string("goal")
        guard let minutes = try delivery.args.optionalInteger("minutes"), let expiry = delivery.expiry else {
            throw DeviceActionFailure(.badArguments)
        }
        self.minutes = minutes
        self.expiry = expiry
        again = delivery.arguments["again"]?.bool ?? false
        link = try delivery.args.optionalString("link").flatMap(URL.init(string:))
    }

    public static let lastWords: TimeInterval = 60
    static let shortest: TimeInterval = 180

    public func seconds(from now: Date) -> TimeInterval {
        min(max(Self.shortest, Double(minutes) * 120), expiry.timeIntervalSince(now) - Self.lastWords)
    }
}

public enum PhoneErrandTold {
    public static func done(_ report: PhoneLookUpReport, why: String? = nil) -> JSONObject {
        var said: JSONObject
        switch report.result {
        case let .answer(words): said = ["answer": .string(words)]
        case let .stuck(why, words): said = ["stopped": .string(why), "words": .string(words)]
        case let .ended(end): said = stopped(end.rawValue, why: why)
        }
        said["steps"] = .strings(report.steps)
        return said
    }

    public static func stopped(_ end: String, why: String? = nil) -> JSONObject {
        var said: JSONObject = ["stopped": .string(end), "steps": .array([])]
        if let why { said["why"] = .string(why) }
        return said
    }
}
