import Foundation

public enum HandReply: Sendable, Equatable {
    case done
    case failed
    case refused
    case silent
}

public enum HandOrder: Sendable, Equatable {
    case tap(ScreenSpot)
    case hold(ScreenSpot, seconds: Double)
    case swipe(from: ScreenSpot, to: ScreenSpot, seconds: Double)
    case type(String)
    case enter
    case home

    public var words: String {
        switch self {
        case let .tap(spot): "tap \(Self.place(spot))"
        case let .hold(spot, seconds): "hold \(Self.place(spot)) \(Self.milliseconds(seconds))"
        case let .swipe(from, to, seconds): "swipe \(Self.place(from)) \(Self.place(to)) \(Self.milliseconds(seconds))"
        case let .type(text): "type \(text)"
        case .enter: "enter"
        case .home: "home"
        }
    }

    private static func place(_ spot: ScreenSpot) -> String {
        "\(Int((spot.x * 10000).rounded())) \(Int((spot.y * 10000).rounded()))"
    }

    private static func milliseconds(_ seconds: Double) -> Int {
        Int((min(3, max(0.05, seconds)) * 1000).rounded())
    }
}

public protocol PhoneHand: Sendable {
    func carryOut(_ order: HandOrder) async -> HandReply
    func letGo() async
}

public protocol PhoneTime: Sendable {
    var now: TimeInterval { get }
    func pause(_ seconds: TimeInterval) async
}

public enum HimawariWindowPlace: Sendable, Equatable {
    case inFront
    case covered
    case away
}

public protocol HimawariWindow: Sendable {
    var place: HimawariWindowPlace { get async }
    func startFeeling() async
    func felt() async -> [ScreenSpot]
    func stopFeeling() async
}

public enum PhoneErrandEnd: String, Sendable, Equatable {
    case finished
    case ownerStopped
    case ownerTouched
    case phoneCall
    case locked
    case recordingStopped
    case notShared
    case boardGone
    case touchNotFelt
    case handOffAim
    case homeIgnored
    case turnNotSeen
    case noEffect
    case typedWrong
    case noPictures
    case noAnswer
    case notCovered
    case outOfTime
}

public enum PhoneRefusal: String, Sendable, Equatable {
    case oldPicture
    case screenChanged
    case targetChanged
    case sideways
    case outOfReach
    case nearRiskyButton
    case sameSpotAgain
    case unclearRequest
    case pathChanged
}

public enum LastStepResult: String, Sendable, Equatable {
    case worked
    case noEffect = "no_effect"
    case wrong
}

public struct PhonePicture: Sendable {
    public let id: Int
    public let frame: any ScreenFrame
}

public struct PhoneStepsOutcome: Sendable {
    public let done: Int
    public let refusal: PhoneRefusal?
    public let unheard: Bool
    public let changed: Bool
    public let picture: PhonePicture
    let before: [ScreenShades]

    var isWhole: Bool { refusal == nil && !unheard && changed }
}

public struct PhoneErrandStart: Sendable, Equatable {
    public fileprivate(set) var touches = 0
    public fileprivate(set) var offBy: Double?
    public fileprivate(set) var homes = 0
    public fileprivate(set) var left = false
    public fileprivate(set) var turns = 0
    public fileprivate(set) var pictures = 0
    public fileprivate(set) var mostChanged: Double?
}

public struct PhoneErrandTally: Sendable, Equatable {
    public fileprivate(set) var start = PhoneErrandStart()
    public fileprivate(set) var taps = 0
    public fileprivate(set) var hits = 0
    public fileprivate(set) var refusals: [PhoneRefusal: Int] = [:]
    public fileprivate(set) var unheard = 0
    public fileprivate(set) var slowest: TimeInterval = 0
    public fileprivate(set) var longestPictureGap: TimeInterval = 0
    public fileprivate(set) var slowestArrival: TimeInterval = 0
    public fileprivate(set) var stillNotices = 0
    public fileprivate(set) var unseenTouches = 0

    public init() {}
}

public struct PhoneErrandOver: Error, Sendable, Equatable {
    public let end: PhoneErrandEnd

    public init(end: PhoneErrandEnd) {
        self.end = end
    }
}

public struct PhoneErrandBusy: Error, Sendable, Equatable {}

public protocol SharedScreen: Sendable {
    var isShowing: Bool { get }
}

public actor PhoneErrand {
    public static let mostSteps = 6
    static let picturesStayGood: TimeInterval = 3
    static let settledFor: TimeInterval = 0.35
    static let almostSettledFor: TimeInterval = 0.15
    static let stillSettlingFor: TimeInterval = 1
    static let anotherPageShare = 0.3
    static let nothingHappensFor: TimeInterval = 0.8
    static let nothingHeardFor: TimeInterval = 2
    static let settlesWithin: TimeInterval = 3
    static let newerPictureWithin: TimeInterval = 0.6
    static let ineffectiveInARow = 3
    static let feltWithin: TimeInterval = 1
    static let uncoveredWithin: TimeInterval = 5
    static let leavesWithin: TimeInterval = 2
    static let homesAtMost = 3
    static let firstPictureWithin: TimeInterval = 0.6
    static let arrivalsKept = 20
    static let laterThanSeen = 1.5
    static let nextPage = HandOrder.swipe(from: ScreenSpot(x: 0.85, y: 0.5), to: ScreenSpot(x: 0.15, y: 0.5), seconds: 0.25)
    static let pageBefore = HandOrder.swipe(from: ScreenSpot(x: 0.15, y: 0.5), to: ScreenSpot(x: 0.85, y: 0.5), seconds: 0.25)
    static let feelingSpots = [ScreenSpot(x: 0.5, y: 0.4), ScreenSpot(x: 0.3, y: 0.6), ScreenSpot(x: 0.7, y: 0.6)]
    static let glance: TimeInterval = 0.05
    static let longestTypedBytes = 160
    static let mostTypedParts = 5

    private let hand: any PhoneHand
    private let window: any HimawariWindow
    private let screen: any SharedScreen
    private let time: any PhoneTime
    private let face: ScreenFace
    private var watch: ScreenWatch
    private var picture: PhonePicture?
    private var pictureNumber = 0
    private var shownAt: TimeInterval = -.infinity
    private var moving = false
    private var watchingOwner = false
    private var over: PhoneErrandEnd?
    private var waitingForEnd: [UUID: CheckedContinuation<Void, Never>] = [:]
    private var waitingForChange: [UUID: CheckedContinuation<Void, Never>] = [:]
    private var ready = false
    private var awaitingResult: HandOrder?
    private var spotWithoutEffect: ScreenSpot?
    private var ineffective = 0
    private var arrivals: [TimeInterval] = []
    private var heardAt: TimeInterval = -.infinity
    private var unseenTouch = false
    public private(set) var tally = PhoneErrandTally()
    private let times: PhoneErrandTimes

    public init(hand: any PhoneHand, window: any HimawariWindow, screen: any SharedScreen, face: ScreenFace, time: any PhoneTime, times: PhoneErrandTimes = PhoneErrandTimes(), tally: PhoneErrandTally = PhoneErrandTally()) {
        self.hand = hand
        self.window = window
        self.screen = screen
        self.tally = tally
        self.face = face
        self.time = time
        self.times = times
        watch = ScreenWatch(face: face)
    }

    public var end: PhoneErrandEnd? { over }

    public func see(_ frame: any ScreenFrame) async {
        guard over == nil else { return }
        arrivals = arrivals.suffix(Self.arrivalsKept - 1) + [max(0, time.now - frame.takenAt)]
        tally.slowestArrival = max(tally.slowestArrival, arrivals.last ?? 0)
        watch.see(frame)
        if !ready { tally.start.pictures += 1 }
        hear(at: frame.takenAt)
        if watchingOwner, watch.someoneDragged { return await stop(.ownerTouched) }
        if picture == nil || pictureIsOutOfDate { tellOfChange() }
    }

    public func seeNothingNew(at moment: TimeInterval) {
        watch.confirm(at: moment)
        tally.stillNotices += 1
        hear(at: moment)
    }

    private func trustSilence() {
        guard screen.isShowing, let slowest = arrivals.max() else { return }
        watch.confirm(at: time.now - min(slowest * Self.laterThanSeen, Self.picturesStayGood / 2))
    }

    public var lostSight: Bool { unseenTouch && over == nil }

    public func stop(_ end: PhoneErrandEnd) async {
        guard over == nil else { return }
        over = end
        picture = nil
        for waiting in waitingForEnd.values { waiting.resume() }
        waitingForEnd = [:]
        tellOfChange()
        await hand.letGo()
    }

    public func untilOver() async {
        let id = UUID()
        await withTaskCancellationHandler {
            await withCheckedContinuation { waiting in
                if over != nil || Task.isCancelled { waiting.resume() } else { waitingForEnd[id] = waiting }
            }
        } onCancel: {
            Task { await self.stopWaiting(id) }
        }
    }

    public func untilPictureIsOutOfDate() async {
        let id = UUID()
        await withTaskCancellationHandler {
            await withCheckedContinuation { waiting in
                if over != nil || Task.isCancelled || pictureIsOutOfDate { waiting.resume() } else { waitingForChange[id] = waiting }
            }
        } onCancel: {
            Task { await self.stopWaiting(id) }
        }
    }

    private var pictureIsOutOfDate: Bool {
        guard let shades = picture?.frame.shades else { return true }
        return time.now - shownAt < Self.stillSettlingFor ? watch.looksDifferent(from: shades) : watch.changedShare(since: shades) > Self.anotherPageShare
    }

    private func tellOfChange() {
        for waiting in waitingForChange.values { waiting.resume() }
        waitingForChange = [:]
    }

    private func stopWaiting(_ id: UUID) {
        waitingForEnd.removeValue(forKey: id)?.resume()
        waitingForChange.removeValue(forKey: id)?.resume()
    }

    public func judge(_ result: LastStepResult?) async throws {
        try stillReady()
        guard !moving else { throw PhoneErrandBusy() }
        try await learn(result)
    }

    public func feel() async throws {
        try stillOn()
        guard !ready, !moving else { throw PhoneErrandBusy() }
        moving = true
        defer { moving = false }
        await window.startFeeling()
        let end = await feelTheHand()
        await window.stopFeeling()
        if let end { throw await ended(end) }
        try stillOn()
    }

    private func feelTheHand() async -> PhoneErrandEnd? {
        var heard = false
        for spot in Self.feelingSpots {
            guard await waited(Self.uncoveredWithin, until: { await $0.place == .inFront }) else { return .notShared }
            tally.start.touches += 1
            switch await hand.carryOut(.tap(spot)) {
            case .refused: return .boardGone
            case .done: heard = true
            case .failed, .silent: break
            }
            guard let offBy = await nearestTouch(to: spot) else { continue }
            tally.start.offBy = min(offBy, tally.start.offBy ?? .infinity)
            if offBy <= ScreenFace.finger / 2 { return nil }
        }
        if tally.start.offBy != nil { return .handOffAim }
        return heard ? .touchNotFelt : .boardGone
    }

    private func nearestTouch(to spot: ScreenSpot) async -> Double? {
        let asked = time.now
        var nearest: Double?
        while over == nil, time.now - asked < Self.feltWithin {
            nearest = await window.felt().map { face.distance(from: $0, to: spot) }.min()
            if let nearest, nearest <= ScreenFace.finger / 2 { return nearest }
            await time.pause(Self.glance)
        }
        return nearest
    }

    public func begin(proven: Bool = false) async throws -> PhonePicture {
        try stillOn()
        guard !ready, !moving else { throw PhoneErrandBusy() }
        moving = true
        let began = time.now
        defer {
            moving = false
            times.add(.start, time.now - began)
        }
        if proven, let home = try await goHomeOnce() { return home }
        try await goHome()
        _ = await waited(Self.nothingHappensFor) { [weak self] _ in await self?.watch.newest != nil }
        if watch.newest == nil {
            _ = try await send(Self.nextPage)
            try await settle(afterMoving: true)
            try await goHome()
        }
        try await settle(afterMoving: true)
        var swipesHeard = false
        for _ in 0 ..< 2 {
            guard let home = watch.newest?.shades else { throw await ended(.noPictures) }
            guard home.isUpright else { throw await ended(.turnNotSeen) }
            let (turned, heard) = try await turn(Self.nextPage, awayFrom: home)
            swipesHeard = swipesHeard || heard
            guard turned, let next = watch.newest?.shades else { continue }
            guard try await turn(Self.pageBefore, awayFrom: next).turned else { continue }
            ready = true
            return try show()
        }
        guard swipesHeard else { throw await ended(.turnNotSeen) }
        ready = true
        return try show()
    }

    public func seeAgain() async throws -> PhonePicture {
        try stillReady()
        guard !moving else { throw PhoneErrandBusy() }
        moving = true
        defer { moving = false }
        try await learn(.noEffect)
        let asked = time.now
        try await goHome()
        if await !heardSomething(since: asked) {
            _ = try await send(Self.nextPage)
            guard await heardSomething(since: asked) else { throw await ended(.noPictures) }
            try await goHome()
        }
        unseenTouch = false
        try await settle(afterMoving: true)
        return try show()
    }

    private func heardSomething(since moment: TimeInterval) async -> Bool {
        await waited(Self.nothingHappensFor) { [weak self] _ in await (self?.watch.newest?.takenAt ?? 0) > moment }
    }

    public func beginElsewhere() async throws -> PhonePicture? {
        try stillOn()
        guard !ready, !moving else { throw PhoneErrandBusy() }
        moving = true
        let began = time.now
        defer {
            moving = false
            times.add(.start, time.now - began)
        }
        guard await waited(Self.leavesWithin, until: { await $0.place == .away }) else {
            try stillOn()
            return nil
        }
        tally.start.left = true
        try await settle(afterMoving: true)
        guard let shown = watch.newest, shown.takenAt > began, shown.shades.isUpright else { return nil }
        ready = true
        return try show()
    }

    private func goHomeOnce() async throws -> PhonePicture? {
        let wasInFront = await window.place != .away
        if !wasInFront { _ = await waited(Self.firstPictureWithin) { [weak self] _ in await self?.watch.newest != nil } }
        let before = watch.newest?.shades
        let pressed = time.now
        try await goHome()
        _ = await waited(Self.nothingHappensFor) { [weak self] _ in await (self?.watch.newest?.takenAt ?? 0) > pressed }
        guard let moving = watch.newest, moving.takenAt > pressed else { return nil }
        try await settle(afterMoving: true)
        guard let home = watch.newest?.shades, home.isUpright else { return nil }
        guard wasInFront || watch.looksDifferent(from: before ?? moving.shades) else { return nil }
        ready = true
        return try show()
    }

    private func goHome() async throws {
        _ = await waited(Self.uncoveredWithin) { await $0.place != .covered }
        for _ in 0 ..< Self.homesAtMost {
            tally.start.homes += 1
            guard try await send(.home) != .refused else { throw await ended(.boardGone) }
            tally.start.left = await waited(Self.leavesWithin) { await $0.place == .away }
            try stillOn()
            if tally.start.left { return }
        }
        throw await ended(.homeIgnored)
    }

    private func waited(_ limit: TimeInterval, until holds: @Sendable (any HimawariWindow) async -> Bool) async -> Bool {
        let asked = time.now
        while over == nil {
            if await holds(window) { return true }
            guard time.now - asked < limit else { return false }
            await time.pause(Self.glance)
        }
        return false
    }

    public func look(after result: LastStepResult? = nil) async throws -> PhonePicture {
        try stillReady()
        guard !moving else { throw PhoneErrandBusy() }
        moving = true
        defer { moving = false }
        try await learn(result)
        try await settle(afterMoving: false, calmFor: Self.almostSettledFor)
        return try show()
    }

    public func act(
        on pictureId: Int,
        steps: [HandOrder],
        riskyButtons: [ScreenBox],
        after result: LastStepResult? = nil,
        movingOn: Bool = false
    ) async throws -> PhoneStepsOutcome {
        try stillReady()
        guard !moving else { throw PhoneErrandBusy() }
        moving = true
        defer { moving = false }
        try await learn(result)
        guard !unseenTouch else { throw await ended(.noPictures) }
        guard let seen = picture, seen.id == pictureId else { return try await refuse(.oldPicture) }
        picture = nil
        watchingOwner = true
        guard !steps.isEmpty, Self.moves(in: steps) <= Self.mostSteps, riskyButtons.allSatisfy(\.isReal) else {
            return try await refuse(.unclearRequest)
        }
        var changed = false
        var earlier: [ScreenShades] = []
        for (index, step) in steps.enumerated() {
            await waitForNewer()
            try stillReady()
            if let refusal = refusal(for: step, first: index == 0, seen: seen, riskyButtons: riskyButtons, changed: changed) {
                return try await refuse(refusal, done: earlier, changed: changed)
            }
            guard let before = watch.newest?.shades else { throw await ended(.noPictures) }
            watchingOwner = false
            let began = time.now
            let reply = try await send(step)
            awaitingResult = step
            if case .tap = step { tally.taps += 1 }
            if reply == .refused {
                awaitingResult = nil
                if case .tap = step { tally.taps -= 1 }
                return try await refuse(.unclearRequest, done: earlier, changed: changed)
            }
            earlier.append(before)
            try await settle(afterMoving: true, calmFor: index == steps.count - 1 && !movingOn ? Self.almostSettledFor : Self.settledFor)
            tally.slowest = max(tally.slowest, time.now - began)
            unseenTouch = heardAt <= began
            if unseenTouch { tally.unseenTouches += 1 }
            changed = watch.somethingChanged(since: before)
            if case let .tap(spot) = step { spotWithoutEffect = changed ? nil : spot }
            if reply != .done || !changed {
                if reply != .done { tally.unheard += 1 }
                return PhoneStepsOutcome(done: index + 1, refusal: nil, unheard: reply != .done, changed: changed, picture: try show(), before: earlier)
            }
        }
        return PhoneStepsOutcome(done: steps.count, refusal: nil, unheard: false, changed: changed, picture: try show(), before: earlier)
    }

    private static func moves(in steps: [HandOrder]) -> Int {
        var count = 0
        var typing = false
        for step in steps {
            guard case .type = step else {
                count += 1
                typing = false
                continue
            }
            if !typing { count += 1 }
            typing = true
        }
        return count
    }

    public static func typing(_ text: String) -> [HandOrder]? {
        guard !text.isEmpty, text.unicodeScalars.allSatisfy({ $0.value >= 0x20 && $0.value != 0x7F }) else { return nil }
        var parts: [String] = [""]
        for letter in text {
            guard letter.utf8.count <= longestTypedBytes else { return nil }
            if parts[parts.count - 1].utf8.count + letter.utf8.count > longestTypedBytes { parts.append("") }
            parts[parts.count - 1].append(letter)
        }
        return parts.count <= mostTypedParts ? parts.map(HandOrder.type) : nil
    }

    private func refusal(for step: HandOrder, first: Bool, seen: PhonePicture, riskyButtons: [ScreenBox], changed: Bool) -> PhoneRefusal? {
        let shades = seen.frame.shades
        guard let now = watch.newest?.shades, time.now - watch.confirmedAt <= Self.picturesStayGood else { return .oldPicture }
        guard now.isUpright, now.rows == shades.rows else { return .sideways }
        if first, watch.looksDifferent(from: shades) { return .screenChanged }
        let spots: [ScreenSpot]
        switch step {
        case let .tap(spot), let .hold(spot, _): spots = [spot]
        case let .swipe(from, to, _): spots = [from, to]
        case .type, .enter, .home: return nil
        }
        guard spots.allSatisfy(face.allows), let spot = spots.first else { return .outOfReach }
        if riskyButtons.contains(where: { face.distance(from: spot, to: $0) < ScreenFace.finger }) { return .nearRiskyButton }
        if watch.targetChanged(at: spot, since: shades, takenAt: seen.frame.takenAt) { return .targetChanged }
        if case .tap = step, let old = spotWithoutEffect, face.distance(from: spot, to: old) < ScreenFace.finger / 2 { return .sameSpotAgain }
        return nil
    }

    private func learn(_ result: LastStepResult?) async throws {
        guard let step = awaitingResult, let result else { return }
        awaitingResult = nil
        if result == .worked {
            if case .tap = step { tally.hits += 1 }
            ineffective = 0
            return
        }
        if case .type = step, result == .wrong { throw await ended(.typedWrong) }
        ineffective += 1
        if ineffective >= Self.ineffectiveInARow { throw await ended(.noEffect) }
    }

    func noteRefusal(_ refusal: PhoneRefusal) {
        tally.refusals[refusal, default: 0] += 1
    }

    private func refuse(_ refusal: PhoneRefusal, done earlier: [ScreenShades] = [], changed: Bool = false) async throws -> PhoneStepsOutcome {
        noteRefusal(refusal)
        try await settle(afterMoving: false)
        return PhoneStepsOutcome(done: earlier.count, refusal: refusal, unheard: false, changed: changed, picture: try show(), before: earlier)
    }

    private func turn(_ page: HandOrder, awayFrom before: ScreenShades) async throws -> (turned: Bool, heard: Bool) {
        let reply = try await send(page)
        guard reply != .refused else { throw await ended(.boardGone) }
        try await settle(afterMoving: true)
        tally.start.turns += 1
        tally.start.mostChanged = max(tally.start.mostChanged ?? 0, watch.changedShare(since: before))
        return (watch.looksDifferent(from: before), reply == .done)
    }

    private func send(_ order: HandOrder) async throws -> HandReply {
        let asked = time.now
        let reply = await hand.carryOut(order)
        times.add(.hand, time.now - asked)
        try stillOn()
        return reply
    }

    private func waitForNewer() async {
        let asked = time.now
        while over == nil, watch.confirmedAt <= asked, time.now - asked < Self.newerPictureWithin {
            await time.pause(Self.glance)
            trustSilence()
        }
    }

    private func settle(afterMoving: Bool, calmFor: TimeInterval = settledFor) async throws {
        watchingOwner = false
        let began = time.now
        defer { if ready { times.add(.wait, time.now - began) } }
        let since = afterMoving ? began : began - calmFor
        if afterMoving { watch.startOver() }
        while true {
            try stillOn()
            trustSilence()
            let seen = watch.confirmedAt
            let stirred = watch.stirredAt
            let quiet = seen - max(stirred, since) >= calmFor
            let sure = !afterMoving || stirred > since || seen - since >= (heardAt > since ? Self.nothingHappensFor : Self.nothingHeardFor)
            if quiet, sure { return }
            let waited = time.now - began
            if waited >= Self.settlesWithin, seen > since { return }
            if waited >= Self.settlesWithin * 2 { throw await ended(.noPictures) }
            await time.pause(Self.glance)
        }
    }

    private func show() throws -> PhonePicture {
        try stillOn()
        guard let frame = watch.newest else { throw PhoneErrandOver(end: .noPictures) }
        pictureNumber += 1
        let next = PhonePicture(id: pictureNumber, frame: frame)
        picture = next
        shownAt = time.now
        watch.forgetDrag()
        watchingOwner = true
        return next
    }

    private func hear(at moment: TimeInterval) {
        if heardAt.isFinite { tally.longestPictureGap = max(tally.longestPictureGap, moment - heardAt) }
        heardAt = max(heardAt, moment)
    }

    private func ended(_ end: PhoneErrandEnd) async -> PhoneErrandOver {
        await stop(end)
        return PhoneErrandOver(end: over ?? end)
    }

    private func stillOn() throws {
        if let over { throw PhoneErrandOver(end: over) }
    }

    private func stillReady() throws {
        try stillOn()
        guard ready else { throw PhoneErrandOver(end: .touchNotFelt) }
    }
}
