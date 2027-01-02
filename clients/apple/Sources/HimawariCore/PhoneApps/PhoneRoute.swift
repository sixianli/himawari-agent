import Foundation

public struct ScreenWord: Sendable, Equatable {
    public let text: String
    public let box: ScreenBox

    public init(text: String, box: ScreenBox) {
        self.text = text
        self.box = box
    }

    var middle: ScreenSpot { ScreenSpot(x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2) }

    var plain: String { Self.plain(text) }

    static func plain(_ text: String) -> String {
        var told = ""
        for letter in text.lowercased() where !letter.isWhitespace {
            if !letter.isNumber { told.append(letter) } else if told.last != "0" { told.append("0") }
        }
        return told
    }
}

public struct ScreenPrint: Codable, Sendable, Equatable {
    private static let pageColumns = 14
    private static let pageRows = 30
    private static let patchReach = ScreenFace.finger * 1.5
    private static let patchBlocks = 11

    private let slopes: String

    init(page shades: ScreenShades, face: ScreenFace) {
        let top = face.untouchableTop / face.height
        self.init(shades, left: 0, top: top, right: 1, bottom: 1, columns: Self.pageColumns, rows: Self.pageRows)
    }

    init(around spot: ScreenSpot, in shades: ScreenShades, face: ScreenFace) {
        let across = Self.patchReach / face.width
        let down = Self.patchReach / face.height
        self.init(shades, left: spot.x - across, top: spot.y - down, right: spot.x + across, bottom: spot.y + down, columns: Self.patchBlocks, rows: Self.patchBlocks)
    }

    private init(_ shades: ScreenShades, left: Double, top: Double, right: Double, bottom: Double, columns: Int, rows: Int) {
        let wide = (right - left) / Double(columns)
        let tall = (bottom - top) / Double(rows)
        var blocks: [[Int]] = []
        for row in 0 ..< rows {
            let from = top + tall * Double(row)
            var line: [Int] = []
            for column in 0 ..< columns {
                let start = left + wide * Double(column)
                line.append(shades.average(left: start, top: from, right: start + wide, bottom: from + tall))
            }
            blocks.append(line)
        }
        var told = ""
        for row in 0 ..< rows {
            for column in 0 ..< columns {
                if column + 1 < columns { told.append(Self.slope(blocks[row][column], blocks[row][column + 1])) }
                if row + 1 < rows { told.append(Self.slope(blocks[row][column], blocks[row + 1][column])) }
            }
        }
        slopes = told
    }

    private static func slope(_ one: Int, _ other: Int) -> Character {
        other - one > ScreenShades.differs ? "u" : one - other > ScreenShades.differs ? "d" : "s"
    }

    func difference(from other: ScreenPrint) -> Double {
        guard slopes.utf8.count == other.slopes.utf8.count, !slopes.isEmpty else { return 1 }
        return Double(zip(slopes.utf8, other.slopes.utf8).reduce(0) { $0 + ($1.0 == $1.1 ? 0 : 1) }) / Double(slopes.utf8.count)
    }
}

public struct PhoneLandmark: Codable, Sendable, Equatable {
    private static let nearby = ScreenFace.finger * 2
    private static let mayMove = ScreenFace.finger * 2
    private static let patchMayDiffer = 0.04
    private static let movedPatchMayDiffer = 0.25
    static let pageMayDiffer = 0.04

    public let word: String?
    let x: Double
    let y: Double
    private let patch: ScreenPrint
    private let beside: Set<UInt64>

    var spot: ScreenSpot { ScreenSpot(x: x, y: y) }

    init(at spot: ScreenSpot, on shades: ScreenShades, words: [ScreenWord], face: ScreenFace, salt: UInt64) {
        let target = words.first { face.distance(from: spot, to: $0.box) == 0 }
        word = target?.text
        x = spot.x
        y = spot.y
        patch = ScreenPrint(around: spot, in: shades, face: face)
        beside = Self.beside(spot, except: target, in: words, face: face, salt: salt)
    }

    func standsStill(on shades: ScreenShades, page: ScreenPrint, face: ScreenFace) -> Bool {
        ScreenPrint(page: shades, face: face).difference(from: page) <= Self.pageMayDiffer && differs(at: spot, on: shades, face: face) <= Self.patchMayDiffer
    }

    func find(on shades: ScreenShades, words: [ScreenWord], face: ScreenFace, salt: UInt64) -> ScreenSpot? {
        guard let word else { return nil }
        let same = words.filter { $0.plain == ScreenWord.plain(word) && face.distance(from: spot, to: $0.middle) <= Self.mayMove }
        guard same.count == 1, let target = same.first else { return nil }
        let found = target.middle
        guard differs(at: found, on: shades, face: face) <= Self.movedPatchMayDiffer else { return nil }
        return Self.beside(found, except: target, in: words, face: face, salt: salt).isSubset(of: beside) ? found : nil
    }

    private func differs(at spot: ScreenSpot, on shades: ScreenShades, face: ScreenFace) -> Double {
        ScreenPrint(around: spot, in: shades, face: face).difference(from: patch)
    }

    private static func beside(_ spot: ScreenSpot, except target: ScreenWord?, in words: [ScreenWord], face: ScreenFace, salt: UInt64) -> Set<UInt64> {
        Set(words.filter { $0 != target && face.distance(from: spot, to: $0.box) <= nearby }.map { mark($0.plain, salt: salt) })
    }

    static func marks(_ words: [ScreenWord], salt: UInt64) -> Set<UInt64> { Set(words.map { mark($0.plain, salt: salt) }) }

    private static func mark(_ text: String, salt: UInt64) -> UInt64 {
        text.utf8.reduce(0xCBF2_9CE4_8422_2325 ^ salt) { ($0 ^ UInt64($1)) &* 0x100_0000_01B3 }
    }
}

public struct PhoneRoute: Codable, Sendable, Equatable {
    public enum Move: Codable, Sendable, Equatable {
        case tap
        case hold(seconds: Double)
        case swipe(fromX: Double, fromY: Double, toX: Double, toY: Double, seconds: Double)
        case type
        case enter
    }

    public struct Step: Codable, Sendable, Equatable {
        public let move: Move
        public let landmark: PhoneLandmark?
        let page: ScreenPrint
        var shown: Set<UInt64> = []
    }

    public let steps: [Step]
    fileprivate(set) var missed = 0
    fileprivate(set) var usedAt: Date

    func startsHere(on shades: ScreenShades, words: [ScreenWord], face: ScreenFace, salt: UInt64) -> Bool {
        guard let first = steps.first, let landmark = first.landmark else { return false }
        return landmark.standsStill(on: shades, page: first.page, face: face) || landmark.find(on: shades, words: words, face: face, salt: salt) != nil
    }

    fileprivate func isSamePath(as other: PhoneRoute) -> Bool {
        steps.count == other.steps.count && zip(steps, other.steps).allSatisfy { $0.move == $1.move && $0.landmark?.word == $1.landmark?.word && (($0.landmark == nil) == ($1.landmark == nil)) }
    }

    fileprivate func begins(_ longer: PhoneRoute) -> Bool {
        longer.steps.count > steps.count && PhoneRoute(steps: Array(longer.steps.prefix(steps.count)), usedAt: usedAt).isSamePath(as: self)
    }
}

public struct PhoneRouteBook: Codable, Sendable, Equatable {
    public static let offeredAtMost = 12
    public static let longest = 40
    private static let forgottenAfter: TimeInterval = 90 * 24 * 60 * 60
    private static let droppedAfter = 2

    let salt: UInt64
    private var routes: [String: [PhoneRoute]] = [:]
    private var hosts: [String: String] = [:]

    public init(salt: UInt64 = .random(in: .min ... .max)) {
        self.salt = salt
    }

    func routes(in app: String) -> [PhoneRoute] { routes[ScreenWord.plain(app)] ?? [] }

    func host(for app: String) -> String? { hosts[ScreenWord.plain(app)] }

    mutating func opened(_ app: String, through host: String, worked: Bool) {
        let name = ScreenWord.plain(app)
        if worked { hosts[name] = host } else if hosts[name] == host { hosts[name] = nil }
    }

    mutating func keep(_ route: PhoneRoute, in app: String) {
        let name = ScreenWord.plain(app)
        var kept = (routes[name] ?? []).filter { !$0.isSamePath(as: route) && !$0.begins(route) }
        if !kept.contains(where: route.begins) { kept.append(route) }
        routes[name] = kept.filter { route.usedAt.timeIntervalSince($0.usedAt) < Self.forgottenAfter }
    }

    mutating func walked(_ route: PhoneRoute, in app: String, whole: Bool, at moment: Date) {
        let name = ScreenWord.plain(app)
        guard let at = routes[name]?.firstIndex(where: { $0.isSamePath(as: route) }) else { return }
        routes[name]?[at].usedAt = moment
        let missed = whole ? 0 : route.missed + 1
        routes[name]?[at].missed = missed
        if missed >= Self.droppedAfter { routes[name]?.remove(at: at) }
    }
}

struct PhonePathBeingWalked {
    private var steps: [PhoneRoute.Step] = []
    private var looks = 0
    private var finished: [[PhoneRoute.Step]] = []

    mutating func add(_ more: [PhoneRoute.Step]) {
        steps += more
        looks += 1
    }

    mutating func breakOff() {
        if looks > 1, steps.count <= PhoneRouteBook.longest, steps.first?.landmark != nil { finished.append(steps) }
        steps = []
        looks = 0
    }

    mutating func routes(at moment: Date) -> [PhoneRoute] {
        breakOff()
        return finished.map { PhoneRoute(steps: $0, usedAt: moment) }
    }
}

public actor PhoneRoutes {
    private var book: PhoneRouteBook
    private let app: String
    private let face: ScreenFace
    private let save: @Sendable (PhoneRouteBook) -> Void

    public init(_ book: PhoneRouteBook, app: String, face: ScreenFace, save: @escaping @Sendable (PhoneRouteBook) -> Void) {
        self.book = book
        self.app = app
        self.face = face
        self.save = save
    }

    func startingHere(on shades: ScreenShades, words: [ScreenWord]) -> [PhoneRoute] {
        Array(
            book.routes(in: app)
                .filter { $0.startsHere(on: shades, words: words, face: face, salt: book.salt) }
                .sorted { $0.usedAt > $1.usedAt }
                .prefix(PhoneRouteBook.offeredAtMost)
        )
    }

    func steps(_ orders: [HandOrder], before: [ScreenShades], words: [ScreenWord]) -> [PhoneRoute.Step]? {
        guard orders.count == before.count else { return nil }
        var steps: [PhoneRoute.Step] = []
        for (order, shades) in zip(orders, before) {
            let move: PhoneRoute.Move
            var landmark: PhoneLandmark?
            switch order {
            case let .tap(spot): (move, landmark) = (.tap, self.landmark(at: spot, on: shades, words: words))
            case let .hold(spot, seconds): (move, landmark) = (.hold(seconds: seconds), self.landmark(at: spot, on: shades, words: words))
            case let .swipe(from, to, seconds): move = .swipe(fromX: from.x, fromY: from.y, toX: to.x, toY: to.y, seconds: seconds)
            case .type: move = .type
            case .enter: move = .enter
            case .home: return nil
            }
            if move == .type, steps.last?.move == .type { continue }
            steps.append(PhoneRoute.Step(move: move, landmark: landmark, page: ScreenPrint(page: shades, face: face), shown: move == .enter ? PhoneLandmark.marks(words, salt: book.salt) : []))
        }
        return steps
    }

    func landmark(at spot: ScreenSpot, on shades: ScreenShades, words: [ScreenWord]) -> PhoneLandmark {
        PhoneLandmark(at: spot, on: shades, words: words, face: face, salt: book.salt)
    }

    func standsStill(_ step: PhoneRoute.Step, on shades: ScreenShades) -> Bool {
        step.landmark?.standsStill(on: shades, page: step.page, face: face) ?? false
    }

    func find(_ landmark: PhoneLandmark, on shades: ScreenShades, words: [ScreenWord]) -> ScreenSpot? {
        landmark.find(on: shades, words: words, face: face, salt: book.salt)
    }

    func isStillThatPage(_ step: PhoneRoute.Step, on shades: ScreenShades) -> Bool {
        ScreenPrint(page: shades, face: face).difference(from: step.page) <= Self.sameSortOfPage
    }

    func mayEnter(_ step: PhoneRoute.Step, on shades: ScreenShades) -> Bool {
        ScreenPrint(page: shades, face: face).difference(from: step.page) <= PhoneLandmark.pageMayDiffer
    }

    func mayEnter(_ step: PhoneRoute.Step, typed: String, words: [ScreenWord]) -> Bool {
        let wanted = ScreenWord.plain(typed)
        guard words.contains(where: { $0.plain.contains(wanted) }) else { return false }
        return PhoneLandmark.marks(words.filter { !$0.plain.contains(wanted) }, salt: book.salt).isSubset(of: step.shown)
    }

    private static let sameSortOfPage = 0.3

    var knownHost: String? { book.host(for: app) }

    func opened(through host: String, worked: Bool) {
        book.opened(app, through: host, worked: worked)
        save(book)
    }

    func walked(_ route: PhoneRoute, whole: Bool, at moment: Date) {
        book.walked(route, in: app, whole: whole, at: moment)
        save(book)
    }

    func keep(_ routes: [PhoneRoute]) {
        guard !routes.isEmpty else { return }
        for route in routes { book.keep(route, in: app) }
        save(book)
    }
}
