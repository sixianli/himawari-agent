import Foundation

struct Wrong: Error { let words: String }

final class Newest: @unchecked Sendable {
    var picture: PhonePicture
    init(_ picture: PhonePicture) { self.picture = picture }
}

final class Mark: @unchecked Sendable {
    private var used = false

    func first() -> Bool {
        defer { used = true }
        return !used
    }
}

nonisolated func check(_ holds: Bool, _ words: String) throws {
    if !holds { throw Wrong(words: words) }
}

nonisolated func spot(_ place: Place) -> ScreenSpot {
    ScreenSpot(x: (place.x + place.width / 2) / Double(FakePhone.width), y: (place.y + place.height / 2) / Double(FakePhone.height))
}

nonisolated func box(_ place: Place) -> ScreenBox {
    ScreenBox(
        left: place.x / Double(FakePhone.width),
        top: place.y / Double(FakePhone.height),
        right: (place.x + place.width) / Double(FakePhone.width),
        bottom: (place.y + place.height) / Double(FakePhone.height)
    )
}

nonisolated func started(_ manners: PhoneManners = PhoneManners(), seed: UInt64 = 7) async throws -> (FakePhone, PhoneErrand, PhonePicture) {
    let phone = FakePhone(manners, seed: seed)
    let errand = PhoneErrand(hand: phone, window: phone, screen: phone, face: FakePhone.face, time: phone)
    phone.errand = errand
    await phone.pause(0.5)
    try await errand.feel()
    _ = try await errand.begin()
    phone.openApp()
    await phone.pause(1)
    return (phone, errand, try await errand.look())
}

nonisolated func hundredTaps(_ manners: PhoneManners, thinking: ClosedRange<Double>, seed: UInt64) async throws -> String {
    var (phone, errand, picture) = try await started(manners, seed: seed)
    var dice = Dice(seed: seed + 1)
    var asked = 0
    var last: LastStepResult?
    while phone.hits < 100, asked < 400 {
        let seen = picture.frame as! FakeFrame
        await phone.pause(dice.between(thinking.lowerBound, thinking.upperBound))
        asked += 1
        let hitsBefore = phone.hits
        try check(seen.sceneNumber == phone.scene.number, "照着旧画面在想")
        let outcome = try await errand.act(on: picture.id, steps: [.tap(spot(phone.scene.target))], riskyButtons: [], after: last)
        last = outcome.done == 0 ? nil : phone.hits > hitsBefore ? .worked : .noEffect
        if outcome.done > 0 { try check(outcome.changed, "点中了却说没变") }
        picture = outcome.picture
    }
    let tally = await errand.tally
    try check(phone.hits == 100 && phone.touches == 100 && phone.strays == 0 && phone.forbidden == 0, "点中 \(phone.hits)，点了 \(phone.touches)，点偏 \(phone.strays)，不许点的 \(phone.forbidden)")
    try check(tally.taps == 100 && tally.hits >= 99, "自己记的数不对：\(tally)")
    return "点 100 次中 100 次，重看 \(asked - 100) 次，最慢 \(String(format: "%.2f", tally.slowest)) 秒"
}

nonisolated func refuses(_ expected: Set<PhoneRefusal>, manners: PhoneManners = PhoneManners(), target: (@Sendable (FakePhone) -> ScreenSpot)? = nil, risky: (@Sendable (FakePhone) -> [ScreenBox])? = nil, meanwhile: @Sendable (FakePhone) -> Void) async throws -> String {
    let (phone, errand, picture) = try await started(manners)
    let aim = target?(phone) ?? spot(phone.scene.target)
    let buttons = risky?(phone) ?? []
    await phone.pause(1)
    meanwhile(phone)
    await phone.pause(1)
    let outcome = try await errand.act(on: picture.id, steps: [.tap(aim)], riskyButtons: buttons)
    try check(phone.touches == 0, "不该点却点了")
    try check(outcome.done == 0 && outcome.refusal.map(expected.contains) == true, "说的原因不对：\(String(describing: outcome.refusal))")
    return "一下没点：\(outcome.refusal!.rawValue)"
}

nonisolated func ends(_ expected: PhoneErrandEnd, _ work: @Sendable () async throws -> Void) async throws -> String {
    do {
        try await work()
    } catch let over as PhoneErrandOver {
        try check(over.end == expected, "停的原因不对：\(over.end)")
        return "停了：\(over.end.rawValue)"
    }
    throw Wrong(words: "该停却没停")
}

nonisolated func neverStarts(_ expected: PhoneErrandEnd, _ manners: PhoneManners) async throws -> (String, PhoneErrandStart) {
    let phone = FakePhone(manners)
    let errand = PhoneErrand(hand: phone, window: phone, screen: phone, face: FakePhone.face, time: phone)
    phone.errand = errand
    await phone.pause(0.5)
    let words = try await ends(expected) {
        try await errand.feel()
        _ = try await errand.begin()
    }
    try check(phone.touches == 0 && phone.letGo == 1, "没停干净")
    return (words, await errand.tally.start)
}

let everyday: [(String, PhoneManners, ClosedRange<Double>)] = [
    ("快", PhoneManners(), 1 ... 2),
    ("想很久", PhoneManners(), 6 ... 15),
    ("图来得晚", PhoneManners(pictureLag: 0.8, pictureLagJitter: 0.6), 2 ... 5),
    ("图很稀", PhoneManners(pictureLag: 0.3, betweenPictures: 1.4), 2 ... 5),
    ("页面开得慢", PhoneManners(opensAfter: 0.2, opensAfterJitter: 0.4), 2 ... 5),
    ("旁边有会动的广告", PhoneManners(advert: true), 2 ... 5),
    ("旁边有轮播图", PhoneManners(slideshow: true), 2 ... 8),
]

struct Case: Sendable {
    let name: String
    let run: @Sendable () async throws -> String

    init(_ name: String, _ run: @escaping @Sendable () async throws -> String) {
        self.name = name
        self.run = run
    }
}

var cases: [Case] = []
for (index, day) in everyday.enumerated() {
    cases.append(Case("该成：\(day.0)", { try await hundredTaps(day.1, thinking: day.2, seed: UInt64(index + 20)) }))
}

let writings = [
    "你好", "明天下午三点开会", "Himawari 查一下", "hello world", "1234567890", "日本語も打てます",
    "混合 mixed テキスト 42", "🌻🐝", "“引号”和（括号）、顿号", String(repeating: "长句子要分几段打", count: 12),
]
cases.append(Case("该成：打字 10 段", {
    for (index, text) in writings.enumerated() {
        var manners = PhoneManners()
        manners.field = true
        let (phone, errand, picture) = try await started(manners, seed: UInt64(index + 3))
        await phone.pause(2)
        let tapped = try await errand.act(on: picture.id, steps: [.tap(spot(phone.scene.target))], riskyButtons: [])
        try check(tapped.done == 1, "输入框没点成：\(String(describing: tapped.refusal))")
        await phone.pause(2)
        let outcome = try await errand.act(on: tapped.picture.id, steps: PhoneErrand.typing(text)!, riskyButtons: [], after: .worked)
        try check(phone.typed == text && outcome.refusal == nil, "打出来的不一样：\(phone.typed)")
    }
    return "10 段全对"
}))
cases.append(Case("该成：一次连做两步", {
    var manners = PhoneManners()
    manners.field = true
    let (phone, errand, picture) = try await started(manners)
    phone.manners.ignoresTaps = false
    let outcome = try await errand.act(on: picture.id, steps: [.type("甲"), .type("乙")], riskyButtons: [])
    try check(outcome.done == 2 && phone.typed == "甲乙", "没连着做完：\(outcome.done)")
    return "两步都做了"
}))

cases += [
    Case("不该点：图用过了", {
        let (phone, errand, picture) = try await started()
        _ = try await errand.act(on: picture.id, steps: [.tap(spot(phone.scene.target))], riskyButtons: [])
        let outcome = try await errand.act(on: picture.id, steps: [.tap(spot(phone.scene.target))], riskyButtons: [], after: .worked)
        try check(phone.touches == 1 && outcome.refusal == .oldPicture, "用过的图又点了")
        return "一下没点：oldPicture"
    }),
    Case("不该点：图停了", {
        let (phone, errand, picture) = try await started()
        phone.sharingStopped = true
        await phone.pause(4)
        let words = try await ends(.noPictures) { _ = try await errand.act(on: picture.id, steps: [.tap(spot(phone.scene.target))], riskyButtons: []) }
        try check(phone.touches == 0, "照旧图点了")
        return words
    }),
    Case("不该点：画面变了", { try await refuses([.screenChanged]) { $0.nextScene() } }),
    Case("不该点：画面一部分变了", { try await refuses([.screenChanged]) { $0.changesLate = true } }),
    Case("不该点：弹窗", { try await refuses([.screenChanged]) { $0.alert = true } }),
    Case("不该点：横幅", { try await refuses([.screenChanged]) { $0.banner = true } }),
    Case("不该点：来电", { try await refuses([.screenChanged]) { $0.call = true } }),
    Case("不该点：横过来了", { try await refuses([.sideways, .screenChanged]) { $0.sideways = true } }),
    Case("不该点：目标在状态栏", { try await refuses([.outOfReach], target: { _ in ScreenSpot(x: 0.5, y: 0.03) }) { _ in } }),
    Case("不该点：目标在最底下", { try await refuses([.outOfReach], target: { _ in ScreenSpot(x: 0.5, y: 0.985) }) { _ in } }),
    Case("不该点：挨着付款", {
        try await refuses([.nearRiskyButton], risky: { phone in
            let place = phone.scene.target
            return [box(Place(x: max(0, place.x - 20), y: place.y + place.height + 15, width: 60, height: 40))]
        }) { _ in }
    }),
    Case("不该点：目标在会动的地方", {
        var manners = PhoneManners()
        manners.advert = true
        return try await refuses([.targetChanged], manners: manners, target: { _ in spot(FakePhone.advertPlace) }) { _ in }
    }),
    Case("不该点：手机不理手指", {
        var manners = PhoneManners()
        manners.zoomOn = false
        let (words, start) = try await neverStarts(.touchNotFelt, manners)
        try check(start.touches == 3 && start.offBy == nil && start.homes == 0, "\(start)")
        return words
    }),
    Case("不该点：板子一直不回话", {
        var manners = PhoneManners()
        manners.dropsOrders = true
        let (words, start) = try await neverStarts(.boardGone, manners)
        try check(start.touches == 3 && start.homes == 0, "\(start)")
        return words
    }),
    Case("不该点：手指点偏了", {
        var manners = PhoneManners()
        manners.aimsOff = 0.1
        let (words, start) = try await neverStarts(.handOffAim, manners)
        try check((start.offBy ?? 0).rounded() == 39 && start.homes == 0, "\(start)")
        return words
    }),
    Case("不该点：回不了主屏幕", {
        var manners = PhoneManners()
        manners.ignoresHome = true
        let (words, start) = try await neverStarts(.homeIgnored, manners)
        try check(start.offBy == 0 && start.homes == 3 && !start.left && start.turns == 0, "\(start)")
        return words
    }),
    Case("该成：系统的共享屏幕窗口还没收走", {
        var manners = PhoneManners()
        manners.sheetLasts = 1
        let (phone, errand, _) = try await started(manners)
        let start = await errand.tally.start
        try check(phone.homePresses == 1 && start.homes == 1 && start.left && start.turns == 2, "\(start)")
        try check((start.mostChanged ?? 0) > 0.05 && start.pictures > 10, "\(start)")
        return "窗口收走以后才回主屏幕，按一次就成"
    }),
    Case("该停：手指在划", {
        let (phone, errand, _) = try await started()
        phone.fingerScroll = (phone.now, 300)
        await phone.pause(1.2)
        try check(await errand.end == .ownerTouched && phone.letGo == 1, "没看出来")
        return "停了：ownerTouched"
    }),
    Case("不该停：广告自己在动", {
        var manners = PhoneManners()
        manners.advert = true
        let (phone, errand, _) = try await started(manners)
        await phone.pause(20)
        try check(await errand.end == nil, "把广告当成了手指")
        return "没停"
    }),
    Case("不该重复：回音丢了", {
        var manners = PhoneManners()
        manners.losesReply = true
        let (phone, errand, picture) = try await started(manners)
        let outcome = try await errand.act(on: picture.id, steps: [.tap(spot(phone.scene.target)), .home], riskyButtons: [])
        try check(phone.touches == 1 && phone.hits == 1 && outcome.unheard && outcome.changed && outcome.done == 1, "点了 \(phone.touches) 次")
        return "只点一次，先看新图"
    }),
    Case("不该重复：没效果又点原处", {
        var manners = PhoneManners()
        manners.ignoresTaps = true
        manners.tellsWhenStill = true
        let (phone, errand, picture) = try await started(manners)
        let first = try await errand.act(on: picture.id, steps: [.tap(spot(phone.scene.target))], riskyButtons: [])
        try check(!first.changed, "没变却说变了")
        let again = try await errand.act(on: first.picture.id, steps: [.tap(spot(phone.scene.target))], riskyButtons: [], after: .noEffect)
        try check(phone.touches == 1 && again.refusal == .sameSpotAgain, "又点了原处")
        return "没有再点"
    }),
    Case("该停：3 次没效果", {
        var manners = PhoneManners()
        manners.ignoresTaps = true
        manners.tellsWhenStill = true
        let (phone, errand, picture) = try await started(manners)
        let now = Newest(picture)
        let words = try await ends(.noEffect) {
            for tries in 0 ..< 5 {
                let aim = ScreenSpot(x: 0.2 + Double(tries % 2) * 0.5, y: 0.3 + Double(tries) * 0.08)
                now.picture = try await errand.act(on: now.picture.id, steps: [.tap(aim)], riskyButtons: [], after: tries == 0 ? nil : .noEffect).picture
            }
        }
        try check(phone.touches == 3, "点了 \(phone.touches) 次")
        return words
    }),
    Case("该停：打出来的字不对", {
        var manners = PhoneManners()
        manners.field = true
        manners.garblesText = true
        let (_, errand, picture) = try await started(manners)
        let outcome = try await errand.act(on: picture.id, steps: PhoneErrand.typing("你好")!, riskyButtons: [])
        return try await ends(.typedWrong) { _ = try await errand.look(after: .wrong) }
            + (outcome.done == 1 ? "" : "，步数不对")
    }),
    Case("不该点：连做时中间冒出弹窗", {
        var manners = PhoneManners()
        manners.field = true
        let (phone, errand, picture) = try await started(manners)
        phone.popsAfterTyping = true
        let outcome = try await errand.act(on: picture.id, steps: [.type("甲"), .tap(spot(phone.scene.target))], riskyButtons: [])
        try check(phone.touches == 0 && outcome.done == 1 && outcome.refusal == .targetChanged, "弹窗上来还点了")
        return "一下没点：targetChanged"
    }),
]

final class FakeEyes: PhoneEyes, @unchecked Sendable {
    let phone: FakePhone
    let decide: @Sendable (FakePhone, FakeFrame, [PhoneStepDone]) async throws -> PhoneDecision
    private(set) var asked = 0
    private(set) var read = 0
    private(set) var told: [PhoneStepDone] = []
    private(set) var said: [String] = []

    func say(_ words: String) { said.append("\(words)@\(phone.hits)") }

    init(_ phone: FakePhone, _ decide: @escaping @Sendable (FakePhone, FakeFrame, [PhoneStepDone]) async throws -> PhoneDecision) {
        self.phone = phone
        self.decide = decide
    }

    func next(on frame: any ScreenFrame, done: [PhoneStepDone], known: @escaping Known) async throws -> PhoneLook {
        asked += 1
        told = done
        let words = phone.words()
        phone.offered = await known(words)
        return PhoneLook(try await decide(phone, frame as! FakeFrame, done), words: words)
    }

    func words(on frame: any ScreenFrame) async -> [ScreenWord]? {
        read += 1
        return phone.words()
    }
}

final class Drawer: @unchecked Sendable {
    var book = PhoneRouteBook(salt: 7)
}

nonisolated func lookUp(
    _ manners: PhoneManners = PhoneManners(),
    minutes: Double = 5,
    app: String = "",
    remembering drawer: Drawer = Drawer(),
    proven: Bool = false,
    link: String? = nil,
    linkOpens: Bool = false,
    _ decide: @escaping @Sendable (FakePhone, FakeFrame, [PhoneStepDone]) async throws -> PhoneDecision
) async -> (PhoneLookUpReport, FakePhone, FakeEyes) {
    let phone = FakePhone(manners)
    let errand = PhoneErrand(hand: phone, window: phone, screen: phone, face: FakePhone.face, time: phone)
    phone.errand = errand
    await phone.pause(0.5)
    let eyes = FakeEyes(phone, decide)
    let routes = PhoneRoutes(drawer.book, app: app, face: FakePhone.face) { drawer.book = $0 }
    let door = PhoneLinkDoor(link: link.flatMap(URL.init(string:))) { _ in
        if linkOpens { phone.openApp() }
        return linkOpens
    }
    let look = PhoneLookUp(
        errand: errand,
        eyes: eyes,
        routes: routes,
        app: PhoneAppToOpen(name: app, note: "打开 App", door: door),
        time: phone,
        proven: proven,
        about: { eyes.say($0) }
    )
    let report = await look.run(until: phone.now + minutes * 60)
    return (report, phone, eyes)
}

let shop = "示例外卖"

nonisolated func threeRounds(announced: Bool, answers: Bool) async throws -> (PhoneLookUpReport, Int, FakePhone, [String]) {
    let phone = FakePhone(PhoneManners())
    let broke = Mark()
    let eyes = FakeEyes(phone) { phone, _, _ in
        if phone.scene.number == 3 { return .answer("到了", last: .worked) }
        if phone.scene.number == 2, broke.first() {
            if announced {
                phone.sharingStopped = true
                await phone.errand.stop(.recordingStopped)
            } else {
                phone.goesDark = true
            }
        }
        return .steps([.tap(spot(phone.scene.target))], risky: [], note: "点入口 \(phone.scene.number)", last: .worked)
    }
    var shares = 0
    let report = try await PhoneErrandRounds.run(time: phone, lasting: { 300 }) { round, earlier in
        if round > 0 {
            shares += 1
            guard answers else { throw PhoneErrandOver(end: .notShared) }
            phone.sharesAgain()
        }
        let errand = PhoneErrand(hand: phone, window: phone, screen: phone, face: FakePhone.face, time: phone, tally: earlier?.tally ?? PhoneErrandTally())
        phone.errand = errand
        return PhoneLookUp(
            errand: errand,
            eyes: eyes,
            routes: PhoneRoutes(PhoneRouteBook(salt: 7), app: shop, face: FakePhone.face) { _ in },
            app: PhoneAppToOpen(name: shop, note: "打开 App", door: PhoneLinkDoor(link: nil) { _ in false }),
            time: phone,
            after: earlier
        )
    }
    return (report, shares, phone, eyes.told.map(\.note))
}

nonisolated func orderTea(_ manners: PhoneManners = PhoneManners(), remembering drawer: Drawer, follows: Bool = true) async -> (PhoneLookUpReport, FakePhone, FakeEyes) {
    await lookUp(manners, app: shop, remembering: drawer) { phone, _, _ in
        await phone.pause(4)
        if phone.scene.number == 6 { return .answer("第六页", last: .worked) }
        if follows, let route = phone.offered.first { return .follow(route, steps: route.steps.count, typed: [], note: "照上次的路走", last: .worked) }
        return .steps([.tap(spot(phone.scene.target))], risky: [], note: "点入口 \(phone.scene.number)", last: .worked, weight: .sameEveryTime)
    }
}

enum Whereabouts: String { case himawari, home, otherApp }

nonisolated func again(from place: Whereabouts, proven: Bool = true, withPicture: Bool = true, _ manners: PhoneManners = PhoneManners()) async throws -> (PhoneErrandTally, FakePhone, Double) {
    let phone = FakePhone(manners)
    if place != .himawari { phone.leaveHimawari(forHome: place == .home) }
    let errand = PhoneErrand(hand: phone, window: phone, screen: phone, face: FakePhone.face, time: phone)
    phone.errand = errand
    phone.recordsAgain(withPicture: withPicture)
    let began = phone.now
    _ = try await errand.begin(proven: proven)
    return (await errand.tally, phone, phone.now - began)
}

nonisolated func route(after report: PhoneLookUpReport, _ route: PhoneRouteHealth = PhoneRouteHealth(), app: String = "1", board: String? = "finger-4", at moment: Double = 0) -> PhoneRouteHealth {
    var route = route
    route.note(report, appVersion: app, boardVersion: board, at: Date(timeIntervalSince1970: moment))
    return route
}

let openIt = PhoneDecision.steps([.tap(ScreenSpot(x: 0.5, y: 0.4))], risky: [], note: "打开 App", last: nil)

cases += [
    Case("从头到尾：打开 App、点五下、查到", {
        let (report, phone, eyes) = await lookUp { phone, _, done in
            await phone.pause(3)
            if done.isEmpty { return openIt }
            if phone.hits == 5 { return .answer("第六页", last: .worked) }
            return .steps([.tap(spot(phone.scene.target))], risky: [], note: "第 \(done.count) 下", last: .worked)
        }
        try check(report.result == .answer("第六页") && report.end == .finished, "\(report)")
        try check(phone.hits == 5 && phone.letGo == 1, "点中 \(phone.hits)，松手 \(phone.letGo)")
        try check(report.steps == ["打开 App"] + (1 ... 5).map { "第 \($0) 下" }, "\(report.steps)")
        try check(eyes.said == ["打开 App@0"] + (1 ... 5).map { "第 \($0) 下@\($0 - 1)" }, "先说再做：\(eyes.said)")
        try check(report.tally.taps == 6 && report.tally.hits == 6 && report.looks == eyes.asked && report.slowestLook >= 3, "\(report)")
        return "查到，6 点 6 中"
    }),
    Case("从头到尾：买一杯美式，停在付款页，付款按钮一直在旁边也不碰", {
        let bought = "乙店冰美式，4.3 元，到店自取"
        let (report, phone, eyes) = await lookUp { phone, _, done in
            let target = phone.scene.target
            let pay = box(Place(x: target.x, y: target.y + target.height + 80, width: 60, height: 40))
            if done.isEmpty { return openIt }
            if phone.hits == 4 { return .stuck(why: "ready_to_pay", words: bought, last: .worked) }
            return .steps([.tap(spot(target))], risky: [pay], note: ["挑乙店", "选中杯", "放进购物车", "去结算"][phone.hits], last: .worked)
        }
        try check(report.result == .stuck(why: "ready_to_pay", words: bought) && report.end == .finished, "\(report)")
        try check(phone.hits == 4 && phone.letGo == 1 && eyes.asked == 6, "点中 \(phone.hits)，问了 \(eyes.asked) 次")
        let card = PhoneErrandLiveState(over: report.result, because: { $0.rawValue })
        try check(card == PhoneErrandLiveState(.yours, bought), "\(card)")
        return "4 步到付款页，写着该你了"
    }),
    Case("从头到尾：会改东西的不做", {
        let (report, phone, _) = await lookUp { _, _, _ in .stuck(why: "would_change", words: "要先登录", last: nil) }
        try check(report.result == .stuck(why: "would_change", words: "要先登录") && phone.touches == 0 && phone.letGo == 1, "\(report)")
        return "一下没点，说了原因"
    }),
    Case("从头到尾：想的时候按停", {
        let (report, phone, _) = await lookUp { phone, _, _ in
            await phone.errand.stop(.ownerStopped)
            try await Task.sleep(for: .seconds(30))
            return openIt
        }
        try check(report.result == .ended(.ownerStopped) && report.end == .ownerStopped && phone.touches == 0 && phone.letGo == 1, "\(report)")
        return "马上停，一下没点"
    }),
    Case("从头到尾：画面盖不住就不发", {
        let (report, phone, _) = await lookUp { _, _, _ in throw PhoneEyesFailure.mayHoldSecrets }
        try check(report.end == .notCovered && phone.touches == 0, "\(report)")
        return "停了：notCovered"
    }),
    Case("从头到尾：断网一次接着做", {
        let (report, _, eyes) = await lookUp { _, _, done in
            struct Dropped: Error {}
            if done.isEmpty { return openIt }
            throw Dropped()
        }
        try check(report.end == .noAnswer && eyes.asked == 4 && report.steps == ["打开 App"], "\(report)")
        let once = Mark()
        let (kept, _, _) = await lookUp { _, _, _ in
            if once.first() { throw PhoneEyesFailure.unanswered }
            return .answer("好", last: nil)
        }
        try check(kept.result == .answer("好"), "\(kept)")
        return "一次没答接着做，三次没答就停"
    }),
    Case("从头到尾：到时间就停", {
        let (report, phone, _) = await lookUp(minutes: 1) { phone, _, done in
            await phone.pause(20)
            return done.isEmpty ? openIt : .steps([.tap(spot(phone.scene.target))], risky: [], note: "再点", last: .worked)
        }
        try check(report.end == .outOfTime && phone.letGo == 1, "\(report)")
        return "停了：outOfTime"
    }),
    Case("从头到尾：没点成的告诉它为什么", {
        let (report, _, eyes) = await lookUp { _, _, done in
            if done.isEmpty { return .steps([.tap(ScreenSpot(x: 0.5, y: 0.02))], risky: [], note: "点状态栏", last: nil) }
            return .stuck(why: "cannot", words: "点不了", last: nil)
        }
        try check(eyes.told == [PhoneStepDone(note: "点状态栏", outcome: .refused, detail: "outOfReach")] && report.steps.isEmpty, "\(eyes.told)")
        return "说了 outOfReach"
    }),
    Case("走过的路：第二次只看两眼，结果一样", {
        let drawer = Drawer()
        let (first, _, eyes) = await orderTea(remembering: drawer)
        try check(first.result == .answer("第六页") && eyes.asked == 6 && first.shortcuts.door == .search, "第一次：\(first)")
        try check(drawer.book.routes(in: shop).map(\.steps.count) == [5], "没记下来：\(drawer.book)")
        let (second, phone, again) = await orderTea(remembering: drawer)
        try check(second.result == first.result && again.asked == 2, "看了 \(again.asked) 眼：\(second)")
        try check(phone.hits == 5 && phone.strays == 0 && second.shortcuts.steps == 5 && second.shortcuts.lost == 0, "\(second)")
        try check(second.tally.taps == 6 && second.tally.hits == 6, "\(second.tally)")
        try check(again.read == 1, "画面一样还去认字：\(again.read) 次")
        return "6 眼变 2 眼，5 步都点中"
    }),
    Case("走过的路：入口挪了一点，认出字就照点", {
        let drawer = Drawer()
        _ = await orderTea(remembering: drawer)
        var manners = PhoneManners()
        manners.targetMovesDown = 30
        let (report, phone, eyes) = await orderTea(manners, remembering: drawer)
        try check(report.result == .answer("第六页") && eyes.asked == 2 && eyes.read > 1 && phone.strays == 0, "\(report) 认字 \(eyes.read) 次")
        return "认了 \(eyes.read) 次字，照样走完"
    }),
    Case("不该点：走旧路时挪远了、字不见了、旁边多出付款、弹出窗口", {
        var far = PhoneManners(), gone = PhoneManners(), pay = PhoneManners(), both = PhoneManners()
        far.targetMovesDown = 130
        gone.wordGoneFrom = 3
        pay.payBesideFrom = 3
        both.payBesideFrom = 3
        both.targetMovesDown = 30
        for (name, manners, hits) in [("挪远了", far, 0), ("字不见了", gone, 2), ("旁边多出付款", pay, 2), ("挪了一点又多出付款", both, 2)] {
            let drawer = Drawer()
            _ = await orderTea(remembering: drawer)
            let (report, phone, _) = await lookUp(manners, app: shop, remembering: drawer) { phone, _, done in
                if done.count > 1 { return .stuck(why: "cannot", words: "交回来了", last: .worked) }
                let route = drawer.book.routes(in: shop)[0]
                return .follow(route, steps: route.steps.count, typed: [], note: "照上次的路走", last: .worked)
            }
            try check(report.result == .stuck(why: "cannot", words: "交回来了") && phone.hits == hits && phone.strays == 0, "\(name)：中 \(phone.hits)，偏 \(phone.strays)，\(report)")
            try check(report.shortcuts.lost == 1 && report.tally.refusals[.pathChanged] == 1, "\(name)：\(report.shortcuts)")
        }
        let drawer = Drawer()
        _ = await orderTea(remembering: drawer)
        let (_, phone, _) = await lookUp(app: shop, remembering: drawer) { phone, _, done in
            if done.count > 1 { return .stuck(why: "cannot", words: "交回来了", last: .worked) }
            phone.alert = true
            await phone.pause(1)
            let route = drawer.book.routes(in: shop)[0]
            return .follow(route, steps: route.steps.count, typed: [], note: "照上次的路走", last: .worked)
        }
        try check(phone.hits == 0 && phone.forbidden == 0, "弹窗：碰了 \(phone.forbidden) 下")
        return "五种都停在原地，交回来"
    }),
    Case("走过的路：搜别的词，照旧路走，打这次的字", {
        let drawer = Drawer()
        var manners = PhoneManners()
        manners.field = true
        let searches = manners
        func search(_ word: String) async -> (PhoneLookUpReport, FakePhone, FakeEyes) {
            await lookUp(searches, remembering: drawer) { phone, _, done in
                if done.isEmpty { return openIt }
                if phone.scene.number == 2 { return .answer("搜到了", last: .worked) }
                if let route = phone.offered.first { return .follow(route, steps: route.steps.count, typed: [word], note: "照上次的路搜", last: .worked) }
                if phone.hits == 0 { return .steps([.tap(spot(phone.scene.target))], risky: [], note: "点搜索框", last: .worked, weight: .sameEveryTime) }
                return .steps([.type(word), .enter], risky: [], note: "搜", last: .worked, weight: .sameEveryTime)
            }
        }
        let (first, one, _) = await search("茶")
        try check(first.result == .answer("搜到了") && one.typed == "茶", "\(first)")
        let kept = String(decoding: try JSONEncoder().encode(drawer.book), as: UTF8.self)
        try check(!kept.contains("茶") && drawer.book.routes(in: "").map(\.steps.count) == [3], "\(kept)")
        let (second, other, eyes) = await search("咖啡")
        try check(second.result == .answer("搜到了") && other.typed == "咖啡" && eyes.asked == 3 && second.shortcuts.steps == 3, "\(second) 打了 \(other.typed)")
        let (stopped, third, _) = await lookUp(searches, remembering: drawer) { phone, _, done in
            phone.popsAfterTyping = true
            if done.isEmpty { return openIt }
            if done.count > 1 { return .stuck(why: "cannot", words: "有个弹窗", last: .worked) }
            let route = drawer.book.routes(in: "")[0]
            return .follow(route, steps: route.steps.count, typed: ["红茶"], note: "照上次的路搜", last: .worked)
        }
        try check(stopped.shortcuts.steps == 2 && third.scene.number == 1, "冒出弹窗还按了回车：\(stopped)")
        return "打的是这次的字，上次的字没存；冒出弹窗就不按回车"
    }),
    Case("走过的路：连着两次走不通就忘掉，成了一次重新数", {
        let drawer = Drawer()
        _ = await orderTea(remembering: drawer)
        var pay = PhoneManners()
        pay.payBesideFrom = 3
        let blocked = pay
        func tryIt(_ manners: PhoneManners) async {
            _ = await lookUp(manners, app: shop, remembering: drawer) { phone, _, done in
                if done.count > 1 || drawer.book.routes(in: shop).isEmpty { return .stuck(why: "cannot", words: "停", last: .worked) }
                let route = drawer.book.routes(in: shop)[0]
                return .follow(route, steps: route.steps.count, typed: [], note: "照上次的路走", last: .worked)
            }
        }
        await tryIt(blocked)
        await tryIt(PhoneManners())
        await tryIt(blocked)
        try check(drawer.book.routes(in: shop).count == 1, "中间成过一次还是忘了")
        await tryIt(blocked)
        try check(drawer.book.routes(in: shop).isEmpty, "两次走不通还留着")
        return "忘掉了"
    }),
    Case("走过的路：照这次条件挑的、会改东西的、没办成的都不记", {
        for weight in [PhoneStepsWeight.thisTimeOnly, .changesSomething] {
            let drawer = Drawer()
            _ = await lookUp(app: shop, remembering: drawer) { phone, _, _ in
                if phone.scene.number == 4 { return .answer("好", last: .worked) }
                return .steps([.tap(spot(phone.scene.target))], risky: [], note: "挑", last: .worked, weight: weight)
            }
            try check(drawer.book.routes(in: shop).isEmpty, "记下了 \(weight)")
        }
        let drawer = Drawer()
        _ = await lookUp(app: shop, remembering: drawer) { phone, _, _ in
            if phone.scene.number == 4 { return .stuck(why: "cannot", words: "没找到", last: .worked) }
            return .steps([.tap(spot(phone.scene.target))], risky: [], note: "挑", last: .worked, weight: .sameEveryTime)
        }
        try check(drawer.book.routes(in: shop).isEmpty, "没办成也记了")
        _ = await orderTea(remembering: drawer)
        let kept = String(decoding: try JSONEncoder().encode(drawer.book), as: UTF8.self)
        try check(kept.contains("入口") && !kept.contains("标题") && !kept.contains("点入口"), "存了不该存的字")
        return "只记每次都一样、不改东西、最后办成的"
    }),
    Case("打开 App：搜名字、点那一行，不问模型；搜不到才让模型看", {
        let (report, phone, eyes) = await lookUp(app: shop) { phone, _, done in
            .answer("到了第 \(phone.scene.number) 页，做过 \(done.map(\.note))", last: .worked)
        }
        try check(report.result == .answer("到了第 1 页，做过 [\"打开 App\"]") && eyes.asked == 1 && phone.touches == 1, "\(report)")
        var manners = PhoneManners()
        manners.searchFinds = "别的"
        let (lost, other, _) = await lookUp(manners, app: shop) { _, _, done in .stuck(why: "cannot", words: "\(done.count)", last: nil) }
        try check(lost.result == .stuck(why: "cannot", words: "0") && lost.shortcuts.door == .eyes && other.touches == 1, "\(lost)")
        return "一眼就到 App 里"
    }),
    Case("打开 App：屏幕静止时系统一张画面都不送", {
        let (report, phone, _) = await lookUp(app: shop) { phone, _, _ in
            await phone.pause(12)
            return phone.hits == 3 ? .answer("到了", last: .worked) : .steps([.tap(spot(phone.scene.target))], risky: [], note: "点入口", last: .worked)
        }
        try check(report.result == .answer("到了") && report.tally.refusals.isEmpty && phone.strays == 0, "\(report)")
        try check(report.tally.longestPictureGap > PhoneErrand.picturesStayGood, "假手机没有静下来：\(report.tally)")
        let (told, _, _) = await lookUp(PhoneManners(tellsWhenStill: true), app: shop) { _, _, _ in .answer("到了", last: .worked) }
        try check(told.result == .answer("到了"), "\(told)")
        return "每眼想 12 秒，照样打开、点三下都中"
    }),
    Case("该成：主屏幕只有一页，翻不动，板子有回话就接着办", {
        let (report, _, _) = await lookUp(PhoneManners(oneHomePage: true), app: shop) { _, _, _ in .answer("到了", last: .worked) }
        try check(report.result == .answer("到了") && report.tally.start.mostChanged == 0, "\(report)")
        return "照样打开 App"
    }),
    Case("该重新看：点了以后一张画面都没来，先退回去再进来，不照旧图接着点", {
        let once = Mark()
        let (report, phone, eyes) = await lookUp(app: shop) { phone, _, _ in
            if phone.scene.number == 3 { return .answer("到了", last: .worked) }
            let first = once.first()
            phone.manners.ignoresTaps = first
            return .steps([.tap(spot(phone.scene.target))], risky: [], note: "点入口", last: first ? .worked : .noEffect)
        }
        phone.manners.ignoresTaps = false
        try check(report.result == .answer("到了") && phone.homePresses >= 2 && phone.strays == 0, "\(report) 看了 \(eyes.asked) 眼")
        return "退回主屏幕看到画面，再进来接着办"
    }),
    Case("该停：共享悄悄断了，没有画面就一下都不再点", {
        let (report, phone, _) = await lookUp(app: shop) { phone, _, _ in
            phone.goesDark = true
            return .steps([.tap(spot(phone.scene.target))], risky: [], note: "点入口", last: .worked)
        }
        try check(report.end == .noPictures && phone.hits == 1 && phone.strays == 0, "中 \(phone.hits) 偏 \(phone.strays)：\(report)")
        return "只点了一下，没有再照旧图点"
    }),
    Case("自己恢复：共享断了，重新接上，做过的步子带着接着办", {
        for (announced, answers) in [(true, true), (false, true), (true, false)] {
            let (report, shares, phone, told) = try await threeRounds(announced: announced, answers: answers)
            if answers {
                try check(report.result == .answer("到了") && shares == 1 && phone.strays == 0, "\(report)")
                try check(told.first == "打开 App" && told.contains("点入口 1") && report.steps.count == told.count, "\(told)")
            } else {
                try check(report.end == .recordingStopped && shares == 1 && report.steps.contains("点入口 1"), "\(report)")
            }
        }
        return "系统说断了、悄悄断了都接得上；你不再共享就停，做过的照实留着"
    }),
    Case("打开 App：直达链接能开就不回主屏幕，开不了照旧", {
        let drawer = Drawer()
        let (report, phone, _) = await lookUp(app: shop, remembering: drawer, proven: true, link: "https://shop.example/search?q=tea", linkOpens: true) { _, _, _ in .answer("到了", last: nil) }
        try check(report.result == .answer("到了") && phone.homePresses == 0 && phone.touches == 0 && report.shortcuts.door == .link, "\(report)")
        try check(drawer.book.host(for: shop) == "shop.example" && !String(decoding: try JSONEncoder().encode(drawer.book), as: UTF8.self).contains("tea"), "\(drawer.book)")
        let (wrong, _, _) = await lookUp(app: shop, remembering: drawer, proven: true, link: nil, linkOpens: true) { _, _, done in
            done.count > 1 ? .stuck(why: "cannot", words: "别的 App", last: nil) : .steps([.home], risky: [], note: "回去", last: .wrong)
        }
        try check(wrong.shortcuts.door == .link && drawer.book.host(for: shop) == nil, "开错了 App 还留着：\(wrong)")
        let (closed, shut, _) = await lookUp(app: shop, proven: true, link: "https://shop.example/", linkOpens: false) { _, _, _ in .answer("到了", last: nil) }
        try check(closed.shortcuts.door == .search && shut.homePresses == 1, "\(closed)")
        for bad in ["http://shop.example/", "shop://pay", "https://a:b@shop.example/", "https://shop.example:8443/"] {
            try check(!PhoneLookUp.isPlainWebLink(URL(string: bad)!), "\(bad) 放过了")
        }
        return "能开就开，开不了就搜"
    }),
    Case("少停：想的时候画面挪了一点，手机自己重新对准", {
        let once = Mark()
        let (report, phone, eyes) = await lookUp { phone, _, done in
            if done.isEmpty { return openIt }
            if phone.hits == 1 { return .answer("成了", last: .worked) }
            let aim = spot(phone.scene.target)
            await phone.pause(2)
            if once.first() { phone.pushTargetDown(30) }
            await phone.pause(1)
            return .steps([.tap(aim)], risky: [], note: "点入口", last: .worked, weight: .thisTimeOnly)
        }
        try check(report.result == .answer("成了") && eyes.asked == 3 && phone.strays == 0 && report.shortcuts.realigned == 1, "问了 \(eyes.asked) 次，\(report)")
        let again = Mark()
        let (careful, spared, asked) = await lookUp { phone, _, done in
            if done.isEmpty { return openIt }
            if phone.hits == 1 { return .answer("成了", last: .worked) }
            let aim = spot(phone.scene.target)
            await phone.pause(2)
            if again.first() { phone.pushTargetDown(30) }
            await phone.pause(1)
            return .steps([.tap(aim)], risky: [], note: "放进购物车", last: .worked)
        }
        try check(careful.shortcuts.realigned == 0 && asked.asked == 4 && spared.strays == 0, "会改东西的也自己重点了：\(careful)")
        return "不用重想；会改东西的那一步照旧交回模型"
    }),
    Case("少停：想的时候换了一页，马上照新的一页重想", {
        let once = Mark()
        let (report, phone, _) = await lookUp { phone, _, done in
            if done.isEmpty { return openIt }
            if once.first() {
                await phone.pause(2)
                phone.nextScene()
                await phone.pause(1)
                try await Task.sleep(for: .seconds(30))
            }
            return .answer("第 \(phone.scene.number) 页", last: .worked)
        }
        try check(report.result == .answer("第 2 页") && report.shortcuts.outOfDate == 1 && phone.strays == 0, "\(report)")
        return "旧的那次作废"
    }),
    Case("该停：同一个原因连着两次", {
        let once = route(after: PhoneLookUpReport(ended: .ownerStopped), route(after: PhoneLookUpReport(ended: .noPictures)))
        try check(!once.isPaused(appVersion: "1"), "一次就停用了")
        let twice = route(after: PhoneLookUpReport(ended: .noPictures), once)
        try check(twice.isPaused(appVersion: "1") && !twice.isPaused(appVersion: "2"), "没停用，或者换了版本还停着")
        let fine = route(after: PhoneLookUpReport(ended: .finished), twice)
        try check(!fine.isPaused(appVersion: "1"), "成了一次还停着")
        let other = route(after: PhoneLookUpReport(ended: .noEffect), route(after: PhoneLookUpReport(ended: .boardGone), fine))
        try check(!other.isPaused(appVersion: "1"), "原因不同也停用了")
        return "两次同因停用，换版本或成了就恢复"
    }),
    Case("少检查：点中过才算，换了程序、过了 24 小时、手指出过错都重新检查", {
        let (hit, _, _) = await lookUp { _, _, done in
            done.isEmpty ? openIt : .answer("好了", last: .worked)
        }
        let (looked, _, _) = await lookUp { _, _, _ in .answer("一眼就看到了", last: nil) }
        try check(hit.tally.hits == 1 && looked.tally.hits == 0, "\(hit.tally) \(looked.tally)")
        let day: Double = 24 * 60 * 60
        func proven(_ route: PhoneRouteHealth, at moment: Double = 60, app: String = "1", board: String? = "finger-4") -> Bool {
            route.handIsProven(at: Date(timeIntervalSince1970: moment), appVersion: app, boardVersion: board)
        }
        let good = route(after: hit)
        try check(proven(good) && proven(good, at: day - 1), "点中过还要重新检查")
        try check(!proven(route(after: looked)), "一下没点也算点中过")
        try check(!proven(good, at: day) && !proven(good, at: -1), "过了 24 小时或时间倒着走还算")
        try check(!proven(good, app: "2") && !proven(good, board: "finger-5"), "换了程序还算")
        try check(proven(good, board: nil), "还没连上板子时，该先当手指是好的，连上再核对")
        try check(proven(route(after: PhoneLookUpReport(ended: .ownerStopped), good)), "你自己停的，不该重新检查")
        for fault in [PhoneErrandEnd.boardGone, .handOffAim, .noEffect, .homeIgnored] {
            try check(!proven(route(after: PhoneLookUpReport(ended: fault), good)), "\(fault.rawValue) 以后还当手指是好的")
        }
        let saved = try JSONDecoder().decode(PhoneRouteHealth.self, from: Data(#"{"inARow":1,"appVersion":"1","end":"noEffect"}"#.utf8))
        try check(!proven(saved) && saved.inARow == 1, "读不出上一版存的")
        return "六样都对"
    }),
    Case("少检查：在别的 App 里，按一次回主屏幕就开始", {
        let (tally, phone, took) = try await again(from: .otherApp)
        try check(tally.start.homes == 1 && tally.start.turns == 0 && phone.homePresses == 1 && phone.touches == 0, "\(tally.start)")
        let (late, _, _) = try await again(from: .otherApp, withPicture: false)
        try check(late.start.turns == 0, "开头没给画面就多检查了：\(late.start)")
        let (full, _, whole) = try await again(from: .otherApp, proven: false)
        try check(full.start.turns == 2 && took < whole / 2, "省得不够：\(took) 比 \(whole)")
        return String(format: "%.1f 秒，全套要 %.1f 秒", took, whole)
    }),
    Case("少检查：刚从 Himawari 开始，看到自己退下去就开始", {
        let (tally, phone, took) = try await again(from: .himawari)
        try check(tally.start.left && tally.start.turns == 0 && phone.homePresses == 1, "\(tally.start)")
        return String(format: "%.1f 秒", took)
    }),
    Case("少检查：本来就停在主屏幕，看不出动没动，照旧翻页核对", {
        let (tally, _, took) = try await again(from: .home)
        try check(tally.start.turns == 2, "没核对就开始了：\(tally.start)")
        let (late, _, _) = try await again(from: .home, withPicture: false)
        try check(late.start.turns == 2, "没有画面时没核对：\(late.start)")
        return String(format: "翻了 2 页，%.1f 秒", took)
    }),
    Case("该停：少检查时板子其实没反应", {
        var manners = PhoneManners()
        manners.dropsOrders = true
        let silent = manners
        return try await ends(.turnNotSeen) { _ = try await again(from: .otherApp, silent) }
    }),
]

let words = PhoneErrand.typing("控制\u{08}字符") == nil && PhoneErrand.typing("") == nil
var failed = !words
if failed { print("错  不能打的字没拦住") }
await withTaskGroup(of: (String, Bool).self) { group in
    let wanted = CommandLine.arguments.dropFirst()
    for one in cases where wanted.isEmpty || wanted.contains(where: one.name.contains) {
        group.addTask {
            do {
                return ("过  \(one.name)：\(try await one.run())", true)
            } catch {
                return ("错  \(one.name)：\((error as? Wrong)?.words ?? "\(error)")", false)
            }
        }
    }
    for await (line, passed) in group {
        print(line)
        if !passed { failed = true }
    }
}
if failed { exit(1) }
print("PHONE_ERRAND_OK")
