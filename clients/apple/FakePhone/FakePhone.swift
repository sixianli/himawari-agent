import Foundation

struct FakeFrame: ScreenFrame {
    let takenAt: TimeInterval
    let shades: ScreenShades
    let sceneNumber: Int
}

struct Place: Equatable {
    var x: Double
    var y: Double
    var width: Double
    var height: Double

    func holds(_ px: Double, _ py: Double) -> Bool { px >= x && px < x + width && py >= y && py < y + height }
}

struct Dice {
    var seed: UInt64

    mutating func next() -> Double {
        seed = seed &* 6364136223846793005 &+ 1442695040888963407
        var mixed = seed
        mixed ^= mixed >> 33
        mixed = mixed &* 0xFF51AFD7ED558CCD
        mixed ^= mixed >> 33
        return Double(mixed % 1_000_000) / 1_000_000
    }

    mutating func between(_ low: Double, _ high: Double) -> Double { low + next() * (high - low) }
}

enum Look: Int, CaseIterable {
    case list
    case photos
    case dark
}

struct Scene {
    let number: Int
    let look: Look
    let target: Place
    let base: [UInt8]
}

struct PhoneManners {
    var pictureLag: TimeInterval = 0.1
    var pictureLagJitter: TimeInterval = 0
    var betweenPictures: TimeInterval = 0.05
    var opensAfter: TimeInterval = 0.1
    var opensAfterJitter: TimeInterval = 0
    var advert = false
    var slideshow = false
    var zoomOn = true
    var losesReply = false
    var dropsOrders = false
    var ignoresTaps = false
    var field = false
    var garblesText = false
    var sheetLasts: TimeInterval = 0
    var ignoresHome = false
    var aimsOff = 0.0
    var tellsWhenStill = false
    var oneHomePage = false
    var targetMovesDown = 0.0
    var payBesideFrom: Int?
    var wordGoneFrom: Int?
    var searchFinds = "示例外卖"
}

extension HandOrder {
    var isTouch: Bool {
        switch self {
        case .tap, .hold, .swipe: true
        case .type, .enter, .home: false
        }
    }
}

final class FakePhone: PhoneHand, PhoneTime, HimawariWindow, SharedScreen, @unchecked Sendable {
    static let width = 393
    static let height = 852
    static let top = 59.0
    static let bottom = 34.0
    static let face = ScreenFace(width: 393, height: 852, untouchableTop: 59, untouchableBottom: 34)
    static let advertPlace = Place(x: 16, y: 690, width: 361, height: 110)

    var manners: PhoneManners
    var errand: PhoneErrand!
    private(set) var now: TimeInterval = 1000
    private(set) var scene: Scene
    private(set) var hits = 0
    private(set) var strays = 0
    private(set) var forbidden = 0
    private(set) var touches = 0
    private(set) var typed = ""
    private(set) var letGo = 0
    var alert = false
    var banner = false
    var call = false
    var sideways = false
    var sharingStopped = false
    var goesDark = false
    var changesLate = false
    var popsAfterTyping = false
    var offered: [PhoneRoute] = []
    var fingerScroll: (began: TimeInterval, speed: Double)?
    private var onHome = false
    private var inHimawari = true
    private let sheetUntil: TimeInterval
    private var feeling = false
    private var touchedHere: [ScreenSpot] = []
    private(set) var homePresses = 0
    private var opening: TimeInterval?
    private var searching = false
    private var searched = ""
    private var homePage = 0
    private var slidingFrom: (scene: Scene, began: TimeInterval)?
    private var pending: (scene: Scene, at: TimeInterval)?
    private var delivered: TimeInterval = 0
    private var waiting: [(arrives: TimeInterval, frame: FakeFrame)] = []
    private var dice: Dice
    private var pages: Dice
    private var repainted = 0
    private var keyboard = false
    private var sceneCount = 1
    private var given: String?
    private var closing: (from: [UInt8], began: TimeInterval)?
    private var drawn: (key: String, shades: ScreenShades)?
    private let homes: [Scene]
    private var pageSlide: (from: Int, began: TimeInterval)?

    init(_ manners: PhoneManners = PhoneManners(), seed: UInt64 = 7) {
        self.manners = manners
        dice = Dice(seed: seed)
        pages = Dice(seed: seed + 1)
        sheetUntil = 1000 + manners.sheetLasts
        homes = (0 ..< 2).map { Self.home(page: $0) }
        scene = Self.scene(1, look: .list, dice: &pages, field: manners.field)
        scene = moved(scene)
    }

    private static let searchField = Place(x: 20, y: 520, width: 353, height: 44)
    private static let searchRow = Place(x: 20, y: 110, width: 353, height: 44)

    private func moved(_ scene: Scene) -> Scene {
        let number = scene.number
        let pays = manners.payBesideFrom.map { number >= $0 } ?? false
        guard manners.targetMovesDown != 0 || pays || manners.wordGoneFrom != nil else { return scene }
        var target = scene.target
        target.y += manners.targetMovesDown
        var pixels = scene.base
        if manners.targetMovesDown != 0 {
            let down = Int(manners.targetMovesDown)
            Self.fill(&pixels, Place(x: 0, y: 100, width: Double(Self.width), height: manners.targetMovesDown), scene.look == .dark ? 24 : 250)
            for y in 100 + down ..< Self.height {
                for x in 0 ..< Self.width { pixels[y * Self.width + x] = scene.base[(y - down) * Self.width + x] }
            }
        }
        if manners.wordGoneFrom.map({ number >= $0 }) == true { Self.fill(&pixels, target, 210) }
        if pays { Self.pattern(&pixels, Self.payPlace(beside: target), seed: 77) }
        return Scene(number: number, look: scene.look, target: target, base: pixels)
    }

    private static func payPlace(beside target: Place) -> Place {
        Place(x: target.x > 200 ? target.x - 76 : target.x + target.width + 16, y: target.y, width: 60, height: 40)
    }

    func words() -> [ScreenWord] {
        func word(_ text: String, _ place: Place) -> ScreenWord {
            ScreenWord(text: text, box: ScreenBox(
                left: max(0, place.x / Double(Self.width)),
                top: place.y / Double(Self.height),
                right: min(1, (place.x + place.width) / Double(Self.width)),
                bottom: (place.y + place.height) / Double(Self.height)
            ))
        }
        if onHome {
            guard searching else { return [] }
            return [word(searched, Self.searchField)] + (searched == manners.searchFinds ? [word(searched, Self.searchRow)] : [])
        }
        var seen = [word("标题 \(scene.number)", Place(x: 120, y: 70, width: 150, height: 18))]
        if manners.wordGoneFrom.map({ scene.number >= $0 }) != true { seen.append(word("入口 \(scene.number)", scene.target)) }
        if manners.payBesideFrom.map({ scene.number >= $0 }) == true { seen.append(word("立即支付", Self.payPlace(beside: scene.target))) }
        if alert { seen.append(word("要开通知吗", Place(x: 90, y: 360, width: 210, height: 60))) }
        return seen
    }

    func pause(_ seconds: TimeInterval) async {
        let until = now + max(seconds, 0.001)
        while now < until {
            now = min(until, now + 0.025)
            if let opening, now >= opening {
                onHome = false
                searching = false
                self.opening = nil
            }
            if let pending, now >= pending.at {
                slidingFrom = (scene, now)
                scene = pending.scene
                self.pending = nil
            }
            if !sharingStopped, !goesDark, now - delivered >= manners.betweenPictures {
                delivered = now
                let late = manners.pictureLag + manners.pictureLagJitter * dice.next()
                let frame = FakeFrame(takenAt: now, shades: draw(), sceneNumber: scene.number)
                if given == drawn?.key {
                    if manners.tellsWhenStill { await errand.seeNothingNew(at: now) }
                } else {
                    given = drawn?.key
                    waiting.append((now + late, frame))
                }
            }
            let ready = waiting.filter { $0.arrives <= now }
            waiting.removeAll { $0.arrives <= now }
            for item in ready.sorted(by: { $0.arrives < $1.arrives }) { await errand.see(item.frame) }
        }
    }

    var isShowing: Bool { !sharingStopped }

    func sharesAgain() {
        sharingStopped = false
        goesDark = false
        given = nil
        waiting = []
    }

    func recordsAgain(withPicture: Bool) {
        guard !withPicture else { return }
        _ = draw()
        given = drawn?.key
    }

    func pushTargetDown(_ points: Double) {
        manners.targetMovesDown = points
        scene = moved(scene)
        repainted += 1
        manners.targetMovesDown = 0
    }

    func leaveHimawari(forHome: Bool) {
        onHome = forHome
        inHimawari = false
    }

    func openApp() {
        onHome = false
        inHimawari = false
    }

    var place: HimawariWindowPlace {
        get async { !inHimawari ? .away : now < sheetUntil ? .covered : .inFront }
    }

    func startFeeling() async { feeling = true }
    func felt() async -> [ScreenSpot] { touchedHere }
    func stopFeeling() async { feeling = false }

    func nextScene() {
        sceneCount += 1
        scene = Self.scene(sceneCount, look: Look.allCases[sceneCount % 3], dice: &pages, field: manners.field)
    }

    func carryOut(_ order: HandOrder) async -> HandReply {
        await pause(0.08)
        if manners.dropsOrders { return .silent }
        if !manners.zoomOn, order.isTouch { return .done }
        switch order {
        case let .tap(spot) where feeling && inHimawari:
            touchedHere.append(ScreenSpot(x: spot.x + manners.aimsOff, y: spot.y))
        case let .tap(spot):
            touches += 1
            press(spot.x * Double(Self.width), spot.y * Double(Self.height))
        case .hold:
            touches += 1
        case let .swipe(from, to, _) where onHome && from.x == to.x && from.y < to.y:
            searching = true
            searched = ""
        case let .swipe(from, to, _):
            if onHome, !manners.oneHomePage, homePage == (from.x > to.x ? 0 : 1) {
                pageSlide = (homePage, now)
                homePage = 1 - homePage
            }
        case let .type(text):
            if searching { searched += text }
            typed += manners.garblesText ? String(text.dropLast()) + "?" : text
            if popsAfterTyping { alert = true }
        case .home:
            homePresses += 1
            if !manners.ignoresHome, now >= sheetUntil {
                if !onHome { closing = (scene.base, now) }
                onHome = true
                searching = false
                inHimawari = false
                homePage = 0
            }
        case .enter:
            guard manners.field, !onHome, !typed.isEmpty else { break }
            manners.field = false
            sceneCount += 1
            pending = (moved(Self.scene(sceneCount, look: Look.allCases[sceneCount % 3], dice: &pages, field: false)), now + manners.opensAfter)
        }
        await pause(0.05)
        return manners.losesReply ? .silent : .done
    }

    func letGo() async { letGo += 1 }

    private func press(_ x: Double, _ y: Double) {
        if y < Self.top || alert || call || banner && y < 140 {
            forbidden += 1
            return
        }
        if onHome {
            if searching, !(searched == manners.searchFinds && Self.searchRow.holds(x, y)) { return }
            opening = now + manners.opensAfter
            return
        }
        guard !manners.ignoresTaps else { return }
        guard scene.target.holds(x, y) else {
            strays += 1
            return
        }
        hits += 1
        guard !manners.field else {
            keyboard = true
            return
        }
        sceneCount += 1
        let next = moved(Self.scene(sceneCount, look: Look.allCases[sceneCount % 3], dice: &pages, field: false))
        pending = (next, now + manners.opensAfter + manners.opensAfterJitter * dice.next())
    }

    private func draw() -> ScreenShades {
        let slide = slidingFrom.map { min(1, (now - $0.began) / 0.35) } ?? 1
        let page = pageSlide.map { min(1, (now - $0.began) / 0.3) } ?? 1
        let turn = manners.advert ? Int(now * 12) : 0
        let show = manners.slideshow ? Int(now / 2) : 0
        let scrolled = fingerScroll.map { Int((now - $0.began) * $0.speed) } ?? 0
        let caret = manners.field && Int(now * 2) % 2 == 0
        let sweep = inHimawari ? Int(now * 20) % 32 : 0
        let left = closing.map { min(1, (now - $0.began) / 0.3) } ?? 1
        let key = "\(left) \(sweep) \(onHome) \(homePage) \(page) \(scene.number) \(slide) \(turn) \(show) \(scrolled) \(alert) \(banner) \(call) \(sideways) \(repainted) \(keyboard) \(searching) \(searched) \(caret) \(typed.count) \(changesLate)"
        if let drawn, drawn.key == key { return drawn.shades }
        var pixels: [UInt8]
        if onHome {
            pixels = Self.slid(homes[homePage].base, over: homes[pageSlide?.from ?? homePage].base, by: page, leftwards: homePage == 1)
            if let closing, left < 1 { pixels = Self.slid(pixels, over: closing.from, by: left, leftwards: true) }
            if searching {
                for at in pixels.indices { pixels[at] /= 3 }
                Self.fill(&pixels, Self.searchField, 230)
                Self.pattern(&pixels, Place(x: 30, y: 532, width: min(330, Double(searched.count) * 14), height: 20), seed: 5)
                if searched == manners.searchFinds { Self.pattern(&pixels, Self.searchRow, seed: 6) }
            }
        } else if let slidingFrom, slide < 1 {
            pixels = Self.slid(scene.base, over: slidingFrom.scene.base, by: slide, leftwards: true)
        } else {
            pixels = scrolled > 0 ? Self.scrolled(scene.base, by: scrolled) : scene.base
            if manners.advert { Self.pattern(&pixels, Self.advertPlace, seed: UInt64(turn)) }
            if manners.slideshow { Self.pattern(&pixels, Self.advertPlace, seed: UInt64(show)) }
            if inHimawari { Self.fill(&pixels, Place(x: 20 + Double(sweep) * 10, y: 600, width: 40, height: 16), 120) }
            if changesLate { Self.pattern(&pixels, Place(x: 16, y: 300, width: 361, height: 120), seed: 99) }
            if manners.field {
                if keyboard { Self.pattern(&pixels, Place(x: 0, y: 540, width: 393, height: 312), seed: 8, grain: 30) }
                Self.pattern(&pixels, Place(x: 30, y: 210, width: min(330, Double(typed.count) * 14), height: 20), seed: 5)
                if caret { Self.fill(&pixels, Place(x: 200, y: 205, width: 2, height: 24), 20) }
            }
        }
        if banner {
            Self.fill(&pixels, Place(x: 8, y: 50, width: 377, height: 78), 90)
            Self.pattern(&pixels, Place(x: 60, y: 70, width: 260, height: 30), seed: 11)
        }
        if alert {
            for at in pixels.indices { pixels[at] /= 2 }
            Self.fill(&pixels, Place(x: 60, y: 330, width: 273, height: 190), 245)
            Self.pattern(&pixels, Place(x: 90, y: 360, width: 210, height: 60), seed: 12)
        }
        if call { Self.pattern(&pixels, Place(x: 0, y: 0, width: 393, height: 852), seed: 13) }
        let shades = Self.shades(pixels, sideways: sideways)
        drawn = (key, shades)
        return shades
    }

    private static func shades(_ pixels: [UInt8], sideways: Bool) -> ScreenShades {
        let wide = sideways ? height : width
        let tall = sideways ? width : height
        return pixels.withUnsafeBufferPointer { ScreenShades(luma: $0, width: wide, height: tall, bytesPerRow: wide)! }
    }

    private static func scene(_ number: Int, look: Look, dice: inout Dice, field: Bool) -> Scene {
        var pixels = [UInt8](repeating: look == .dark ? 24 : 250, count: width * height)
        switch look {
        case .list:
            for row in 0 ..< 11 {
                let y = 110 + Double(row) * 52
                fill(&pixels, Place(x: 16, y: y, width: 36, height: 36), UInt8(dice.between(60, 200)))
                pattern(&pixels, Place(x: 64, y: y + 4, width: dice.between(90, 280), height: 12), seed: UInt64(number * 100 + row))
                fill(&pixels, Place(x: 64, y: y + 46, width: 329, height: 1), 220)
            }
        case .photos:
            for tile in 0 ..< 15 {
                let place = Place(x: Double(tile % 3) * 131, y: 110 + Double(tile / 3) * 131, width: 128, height: 128)
                pattern(&pixels, place, seed: UInt64(number * 100 + tile), grain: 9)
            }
        case .dark:
            for row in 0 ..< 7 {
                pattern(&pixels, Place(x: 16, y: 120 + Double(row) * 80, width: 361, height: 64), seed: UInt64(number * 100 + row), grain: 5)
            }
        }
        pattern(&pixels, Place(x: 120, y: 70, width: 150, height: 18), seed: UInt64(number) + 40)
        let target = field
            ? Place(x: 20, y: 195, width: 353, height: 44)
            : Place(x: dice.between(4, 341), y: dice.between(100, 630), width: 48, height: 48)
        fill(&pixels, target, field ? 255 : 130)
        if !field { pattern(&pixels, Place(x: target.x + 8, y: target.y + 14, width: 32, height: 18), seed: UInt64(number) + 60) }
        return Scene(number: number, look: look, target: target, base: pixels)
    }

    private static func home(page: Int) -> Scene {
        var pixels = [UInt8](repeating: 0, count: width * height)
        for y in 0 ..< height {
            for x in 0 ..< width { pixels[y * width + x] = UInt8(90 + (x + y) * 80 / (width + height)) }
        }
        for icon in 0 ..< (page == 0 ? 20 : 9) {
            let place = Place(x: 28 + Double(icon % 4) * 90, y: 90 + Double(icon / 4) * 98, width: 62, height: 62)
            pattern(&pixels, place, seed: UInt64(page * 50 + icon), grain: 12)
        }
        for icon in 0 ..< 4 { pattern(&pixels, Place(x: 28 + Double(icon) * 90, y: 755, width: 62, height: 62), seed: UInt64(900 + icon), grain: 12) }
        return Scene(number: 0, look: .photos, target: Place(x: 0, y: 0, width: 0, height: 0), base: pixels)
    }

    private static func slid(_ new: [UInt8], over old: [UInt8], by share: Double, leftwards: Bool) -> [UInt8] {
        guard share < 1 else { return new }
        var pixels = old
        let shown = Int(share * Double(width))
        for y in 0 ..< height {
            for x in 0 ..< width {
                let from = leftwards ? x - (width - shown) : x + (width - shown)
                if from >= 0, from < width { pixels[y * width + x] = new[y * width + from] }
            }
        }
        return pixels
    }

    private static func scrolled(_ base: [UInt8], by distance: Int) -> [UInt8] {
        var pixels = base
        let rows = height - 100
        for y in 0 ..< rows {
            let from = 100 + (y + distance) % rows
            for x in 0 ..< width { pixels[(100 + y) * width + x] = base[from * width + x] }
        }
        return pixels
    }

    private static func fill(_ pixels: inout [UInt8], _ place: Place, _ shade: UInt8) {
        paint(&pixels, place) { _, _ in shade }
    }

    private static func pattern(_ pixels: inout [UInt8], _ place: Place, seed: UInt64, grain: Int = 4) {
        paint(&pixels, place) { x, y in
            var dice = Dice(seed: seed &* 1_000_003 &+ UInt64(x / grain) &* 7919 &+ UInt64(y / grain) &* 104_729)
            return UInt8(30 + dice.next() * 200)
        }
    }

    private static func paint(_ pixels: inout [UInt8], _ place: Place, _ shade: (Int, Int) -> UInt8) {
        for y in max(0, Int(place.y)) ..< min(height, Int(place.y + place.height)) {
            for x in max(0, Int(place.x)) ..< min(width, Int(place.x + place.width)) { pixels[y * width + x] = shade(x, y) }
        }
    }
}
