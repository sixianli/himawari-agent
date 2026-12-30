import Foundation

struct Wrong: Error { let words: String }

final class Newest: @unchecked Sendable {
    var picture: PhonePicture
    init(_ picture: PhonePicture) { self.picture = picture }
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
    let errand = PhoneErrand(hand: phone, face: FakePhone.face, time: phone)
    phone.errand = errand
    await phone.pause(0.5)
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
        phone.recordingStalls = true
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
    Case("不该点：Zoom 没开", {
        var manners = PhoneManners()
        manners.zoomOn = false
        let phone = FakePhone(manners)
        let errand = PhoneErrand(hand: phone, face: FakePhone.face, time: phone)
        phone.errand = errand
        await phone.pause(0.5)
        let words = try await ends(.handNotFelt) { _ = try await errand.begin() }
        try check(phone.touches == 0 && phone.letGo == 1, "没停干净")
        return words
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
