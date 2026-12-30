#if os(iOS) && canImport(ScreenCaptureKit)
import CoreGraphics
import Foundation
import HimawariCore
import HimawariDesign
import ImageIO
import Observation
import UIKit
import UserNotifications

@available(iOS 27.0, *)
@MainActor
@Observable
final class HandTrialModel {
    enum Phase: Equatable {
        case ready
        case running
        case finished
    }

    private struct Seen {
        let picture: ScreenTrialPicture
        let pixels: HandTrialPixels
        let sight: HandTrialSight
    }

    private struct Timing {
        static let glance: Duration = .milliseconds(20)
        static let betweenPictures: Duration = .milliseconds(60)
        static let pointerDrawn: Duration = .milliseconds(250)
        static let settle: Duration = .milliseconds(500)
        static let pointerRests: Duration = .milliseconds(200)
        static let lateButCurrent: Duration = .seconds(5)
        static let newPicture: Duration = .seconds(4)
        static let safariOpens: Duration = .seconds(10)
        static let pageOpens: Duration = .seconds(25)
        static let sceneShows: Duration = .seconds(10)
        static let touchFelt: Duration = .milliseconds(900)
        static let fieldFocuses: Duration = .seconds(2)
        static let textArrives: Duration = .seconds(3)
        static let clickEcho: TimeInterval = 2
    }

    private static let savedLedger = "hand-trial.ledger"
    private static let readThenRefused = "HTTP_GATEWAY_BODY_INVALID"
    private static let firstStep = 8
    private static let approachTries = 3
    private static let nudges = 12
    private static let closeEnough = 14.0
    private static let stepRounds = 3
    private static let lostSpotsAllowed = 2
    private static let spotTries = 2
    private static let samePlace = 2.0

    private(set) var phase: Phase = .ready
    private(set) var doing = ""
    private(set) var ledger: HandTrialLedger?
    private(set) var lostPictures: [Data] = []

    @ObservationIgnored private let api: DeviceAPI
    @ObservationIgnored private var board: HandTrialBoard?
    @ObservationIgnored private var capture: ScreenTrialCapture?
    @ObservationIgnored private var server: HandTrialServer?
    @ObservationIgnored private var working: Task<Void, Never>?
    @ObservationIgnored private var listening: Task<Void, Never>?
    @ObservationIgnored private var lastSeen: (takenAt: TimeInterval, seen: Seen?)?
    @ObservationIgnored private var captureStarted = false
    @ObservationIgnored private var captureProblem: String?
    @ObservationIgnored private var scene = HandTrialScene(kind: .measuring, mark: 0, at: nil, note: "")
    @ObservationIgnored private var next: HandTrialScene?
    @ObservationIgnored private var page: (width: Double, height: Double)?
    @ObservationIgnored private var expectingTouch = false
    @ObservationIgnored private var touch: HandTrialPoint?
    @ObservationIgnored private var clickedAt: TimeInterval = 0
    @ObservationIgnored private var ownerTouched = false
    @ObservationIgnored private var focused = false
    @ObservationIgnored private var pasted: String?

    init(api: DeviceAPI) {
        self.api = api
        guard
            let data = UserDefaults.standard.data(forKey: Self.savedLedger),
            var saved = try? JSONDecoder().decode(HandTrialLedger.self, from: data)
        else { return }
        saved.end(.stopped("App 被系统关掉了"))
        ledger = saved
        phase = .finished
    }

    func start() {
        guard phase != .running else { return }
        phase = .running
        UIDevice.current.isBatteryMonitoringEnabled = true
        ledger = HandTrialLedger(startedAt: Date(), pasteGoal: HandTrialPage.pastings.count, battery: Self.battery)
        lastSeen = nil
        lostPictures = []
        captureStarted = false
        captureProblem = nil
        page = nil
        next = nil
        ownerTouched = false
        expectingTouch = false
        clickedAt = 0
        show(.measuring, note: "先量鼠标走多远，别碰屏幕")
        working = Task { [weak self] in await self?.work() }
    }

    func stopByOwner() { working?.cancel() }

    private static var battery: Int? {
        let level = UIDevice.current.batteryLevel
        return level < 0 ? nil : Int((level * 100).rounded())
    }

    private func work() async {
        do {
            _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
            let board = HandTrialBoard()
            self.board = board
            doing = "连板子"
            try await withTaskCancellationHandler {
                try await board.connect()
                try await goThrough(with: board)
            } onCancel: {
                Task { @MainActor in board.leave() }
            }
            try Task.checkCancellation()
            ledger?.end(.finished, battery: Self.battery)
        } catch {
            if ownerTouched {
                ledger?.end(.ownerTouched, battery: Self.battery)
            } else if Task.isCancelled || error is CancellationError {
                ledger?.end(.stoppedByOwner, battery: Self.battery)
            } else {
                ledger?.end(.stopped((error as? HandTrialProblem)?.words ?? error.localizedDescription), battery: Self.battery)
            }
        }
        if let capture {
            if capture.framesWithoutTime > 0 { ledger?.pictureHadNoTime() }
            ledger?.picturesCame(latest: capture.longestDelay, apart: capture.longestGap)
        }
        show(.done, note: "停了，回 Himawari 看结果")
        save()
        phase = .finished
        board?.leave()
        board = nil
        await capture?.stop()
        capture = nil
        listening?.cancel()
        listening = nil
        await notify()
        try? await Task.sleep(for: .seconds(1))
        server?.close()
        server = nil
    }

    private func goThrough(with board: HandTrialBoard) async throws {
        doing = "等你在系统页面里选整个屏幕"
        try await startCapture()
        doing = "打开测试页"
        try await openPage()
        guard let page else { throw HandTrialProblem(words: "测试页没有报到") }
        let first = try await look(forMark: scene.mark)
        doing = "量鼠标走多远"
        let (pointer, step) = try await calibrate(with: board, seen: first, page: page)
        ledger?.calibrated(step: step, error: pointer.worstError / first.sight.scale)
        save()
        doing = "点 \(HandTrialLedger.clickGoal) 次"
        try await clickTargets(with: board, pointer: pointer, step: step, page: page)
        doing = "粘贴 \(HandTrialPage.pastings.count) 段中文"
        try await pasteTexts(with: board, pointer: pointer, step: step)
    }

    private func startCapture() async throws {
        let capture = ScreenTrialCapture()
        self.capture = capture
        listening = Task { [weak self] in
            for await event in capture.events { self?.handle(event) }
        }
        capture.choose()
        while !captureStarted { try await pause(Timing.glance) }
    }

    private func handle(_ event: ScreenTrialEvent) {
        switch event {
        case .started: captureStarted = true
        case .notChosen: captureProblem = "没有选整个屏幕"
        case let .couldNotStart(detail): captureProblem = "录屏没开起来：\(detail)"
        case let .stopped(byOwner, detail): captureProblem = byOwner ? "你停了录屏" : "录屏被系统停了：\(detail)"
        }
    }

    private func openPage() async throws {
        let server = HandTrialServer(
            currentScene: { [weak self] in self?.scene ?? HandTrialScene(kind: .done, mark: 0, at: nil, note: "") },
            answerNote: { [weak self] note in self?.heard(note) ?? HandTrialScene(kind: .done, mark: 0, at: nil, note: "") }
        )
        self.server = server
        let url = try await server.open()
        if
            let inSafari = URL(string: "x-safari-\(url.absoluteString)"),
            await UIApplication.shared.open(inSafari),
            try await wait(upTo: Timing.safariOpens, until: { self.page != nil })
        { return }
        guard await UIApplication.shared.open(url) else { throw HandTrialProblem(words: "浏览器没打开") }
        guard try await wait(upTo: Timing.pageOpens, until: { self.page != nil }) else {
            throw HandTrialProblem(words: "浏览器里的测试页没打开")
        }
    }

    private func calibrate(
        with board: HandTrialBoard,
        seen: Seen,
        page: (width: Double, height: Double)
    ) async throws -> (HandTrialPointer, Int) {
        var step = Self.firstStep
        var found: (HandTrialWalk, HandTrialPoint)?
        for _ in 0..<Self.stepRounds {
            found = nil
            for walk in HandTrialPointer.probes {
                if let place = try await movePointer(walk, step: step, with: board).pointer {
                    found = (walk, place)
                    break
                }
            }
            guard let found, let better = HandTrialPointer.betterStep(than: step, landed: found.1, after: found.0) else { break }
            step = better
        }
        guard let found else { throw HandTrialProblem(words: "录屏的图里一直没看见鼠标进到测试页，所以一次都没点") }
        var pointer = HandTrialPointer(firstWalk: found.0, landed: found.1, pictureWidth: Double(seen.picture.width))
        var lost = 0
        for spot in HandTrialPointer.calibrationSpots {
            let goal = seen.sight.onPicture(HandTrialPoint(x: spot.x * page.width, y: spot.y * page.height))
            let walk = pointer.walk(to: goal)
            var place: HandTrialPoint?
            for _ in 0..<Self.spotTries where place == nil {
                place = try await movePointer(walk, step: step, with: board).pointer
            }
            if let place {
                pointer.landed(place, after: walk)
            } else {
                lost += 1
                guard lost <= Self.lostSpotsAllowed else { throw HandTrialProblem(words: "量距离时有 \(lost) 次看不见鼠标，所以一次都没点") }
            }
        }
        return (pointer, step)
    }

    private func movePointer(_ walk: HandTrialWalk, step: Int, with board: HandTrialBoard) async throws -> (home: Seen, seen: Seen, pointer: HandTrialPoint?) {
        guard let page else { throw HandTrialProblem(words: "测试页没有报到") }
        try await board.home()
        try await pause(Timing.pointerDrawn)
        let before = try await look(forMark: scene.mark, takenAfter: ScreenTrialCapture.now)
        let (seen, place) = try await settle(walk, step: step, with: board, home: before, page: page)
        return (before, seen, place)
    }

    private func settle(
        _ walk: HandTrialWalk,
        step: Int,
        with board: HandTrialBoard,
        home before: Seen,
        page: (width: Double, height: Double)
    ) async throws -> (seen: Seen, pointer: HandTrialPoint?) {
        try await board.walk(walk, step: step)
        try await pause(Timing.pointerDrawn)
        var seen = try await look(forMark: scene.mark, takenAfter: ScreenTrialCapture.now)
        var place = await Self.pointer(before: before, after: seen, page: page)
        let clock = ContinuousClock()
        let limit = clock.now + Timing.newPicture
        while clock.now < limit {
            try await pause(Timing.pointerRests)
            let again = try await look(forMark: scene.mark, takenAfter: ScreenTrialCapture.now)
            let latest = await Self.pointer(before: before, after: again, page: page)
            let rests = switch (place, latest) {
            case (nil, nil): true
            case let (old?, new?): old.distance(to: new) <= Self.samePlace * again.sight.scale
            default: false
            }
            seen = again
            place = latest
            if rests {
                if place == nil { lostPictures = [before.picture.jpeg, seen.picture.jpeg] }
                return (seen, place)
            }
        }
        lostPictures = [before.picture.jpeg, seen.picture.jpeg]
        return (seen, nil)
    }

    private nonisolated static func pointer(before: Seen, after: Seen, page: (width: Double, height: Double)) async -> HandTrialPoint? {
        after.sight.pointer(before: before.pixels, after: after.pixels, pageWidth: page.width, pageHeight: page.height)
    }

    private func approach(_ pointer: HandTrialPointer, step: Int, with board: HandTrialBoard) async throws {
        guard let page else { throw HandTrialProblem(words: "测试页没有报到") }
        for _ in 0..<Self.approachTries {
            let start = try await look(forMark: scene.mark)
            guard let goal = start.sight.target else { throw HandTrialProblem(words: "图里找不到要点的方块") }
            let (home, first, landed) = try await movePointer(pointer.walk(to: goal), step: step, with: board)
            var seen = first
            var place = landed
            for _ in 0..<Self.nudges {
                guard
                    let here = place, let target = seen.sight.target,
                    target.distance(to: goal) <= seen.sight.scale,
                    seen.sight.allows(here, pageWidth: page.width, pageHeight: page.height)
                else { break }
                if here.distance(to: target) <= Self.closeEnough * seen.sight.scale { return }
                (seen, place) = try await settle(pointer.nudge(from: here, to: target), step: step, with: board, home: home, page: page)
            }
        }
        throw HandTrialProblem(words: "\(Self.approachTries) 次都没看见鼠标停在方块上，所以没有点")
    }

    private func press(_ board: HandTrialBoard) async throws {
        touch = nil
        expectingTouch = true
        clickedAt = ScreenTrialCapture.now
        try await board.click()
    }

    private func clickTargets(
        with board: HandTrialBoard,
        pointer: HandTrialPointer,
        step: Int,
        page: (width: Double, height: Double)
    ) async throws {
        var random = SystemRandomNumberGenerator()
        var targets = HandTrialPage.targets(width: page.width, height: page.height, count: HandTrialLedger.clickGoal, using: &random)
        var target = targets.removeFirst()
        show(.target, at: target, note: "点 \(HandTrialLedger.clickGoal) 次，别碰屏幕")
        for _ in 0..<HandTrialLedger.clickGoal {
            let began = ScreenTrialCapture.now
            try await approach(pointer, step: step, with: board)
            lostPictures = []
            let old = lastSeen?.seen?.sight.mark != scene.mark
            let moving = ScreenTrialCapture.now - began
            let coming = targets.first
            next = HandTrialScene(
                kind: coming == nil ? .measuring : .target,
                mark: following(scene.mark),
                at: coming,
                note: coming == nil ? "点完了，接着试粘贴" : scene.note
            )
            try await press(board)
            try await pause(Timing.settle)
            let after = try await look(after: clickedAt)
            let failure = await deliver(after.picture.jpeg)
            let took = ScreenTrialCapture.now - clickedAt
            expectingTouch = false
            next = nil
            let landing: HandTrialLedger.Landing
            if let touch {
                let half = HandTrialLayout.targetSize / 2
                landing = abs(touch.x - target.x) <= half && abs(touch.y - target.y) <= half ? .onTarget : .offTarget
            } else {
                landing = .notFelt
            }
            ledger?.clicked(HandTrialLedger.Click(
                landing: landing,
                usedOldPicture: old,
                toServer: failure == nil ? took : nil,
                moving: moving,
                offBy: touch?.distance(to: target)
            ))
            save()
            if let failure { throw HandTrialProblem(words: "图没到服务器：\(failure)") }
            if touch != nil, !targets.isEmpty { target = targets.removeFirst() }
        }
    }

    private func pasteTexts(with board: HandTrialBoard, pointer: HandTrialPointer, step: Int) async throws {
        for (index, text) in HandTrialPage.pastings.enumerated() {
            focused = false
            pasted = nil
            show(.field, note: "粘贴第 \(index + 1) 段，别碰屏幕")
            try await approach(pointer, step: step, with: board)
            try await press(board)
            _ = try await wait(upTo: Timing.touchFelt, until: { self.touch != nil })
            expectingTouch = false
            guard try await wait(upTo: Timing.fieldFocuses, until: { self.focused }) else {
                ledger?.pasted(.nothing)
                continue
            }
            SystemCopy.write(text)
            try await board.paste()
            _ = try await wait(upTo: Timing.textArrives, until: { self.pasted != nil })
            ledger?.pasted(pasted.map { $0 == text ? .same : .different } ?? .nothing)
            save()
        }
    }

    private func heard(_ note: HandTrialNote) -> HandTrialScene {
        switch note {
        case let .ready(width, height):
            page = (width, height)
        case let .touched(mark, point):
            if expectingTouch, mark == scene.mark {
                expectingTouch = false
                touch = point
                if let next { scene = next }
                next = nil
            } else if phase == .running, ScreenTrialCapture.now - clickedAt > Timing.clickEcho {
                ownerTouched = true
                working?.cancel()
            }
        case let .focused(mark):
            if mark == scene.mark { focused = true }
        case let .pasted(mark, text):
            if mark == scene.mark, pasted == nil { pasted = text }
        }
        return scene
    }

    private func show(_ kind: HandTrialScene.Kind, at point: HandTrialPoint? = nil, note: String) {
        scene = HandTrialScene(kind: kind, mark: following(scene.mark), at: point, note: note)
    }

    private func following(_ mark: Int) -> Int { (mark + 1) % HandTrialLayout.markLimit }

    private func look(forMark mark: Int) async throws -> Seen {
        let clock = ContinuousClock()
        let limit = clock.now + Timing.sceneShows
        while clock.now < limit {
            if let seen = try await glimpse(after: -.infinity), seen.sight.mark == mark { return seen }
            try await pause(Timing.betweenPictures)
        }
        throw HandTrialProblem(words: "录屏的图里看不清测试页，所以没有点。可能没选 Share Entire Screen，或者有弹窗、横幅盖住了它")
    }

    private func look(forMark mark: Int, takenAfter moment: TimeInterval) async throws -> Seen {
        let clock = ContinuousClock()
        let limit = clock.now + Timing.lateButCurrent
        while clock.now < limit {
            if let seen = try await glimpse(after: moment), seen.sight.mark == mark { return seen }
            try await pause(Timing.betweenPictures)
        }
        throw HandTrialProblem(words: "鼠标停下以后，5 秒内没等到看得清测试页的新图，所以没有点")
    }

    private func look(after moment: TimeInterval) async throws -> Seen {
        let clock = ContinuousClock()
        let limit = clock.now + Timing.newPicture
        while clock.now < limit {
            if let seen = try await glimpse(after: moment) { return seen }
            try await pause(Timing.betweenPictures)
        }
        throw HandTrialProblem(words: "点完以后等不到新图，所以停了，没有照旧图接着点")
    }

    private func glimpse(after moment: TimeInterval) async throws -> Seen? {
        guard let capture, let page, let newest = capture.newestTime, newest > moment else { return nil }
        if let lastSeen, lastSeen.takenAt == newest { return lastSeen.seen }
        let width = page.width
        let looked: (TimeInterval, Seen?)? = try await Task.detached {
            guard let picture = capture.picture(after: moment) else { return nil }
            guard let pixels = Self.pixels(of: picture.jpeg) else { throw HandTrialProblem(words: "录屏的图打不开") }
            let seen = HandTrialSight.read(pixels, pageWidth: width).map { Seen(picture: picture, pixels: pixels, sight: $0) }
            return (picture.takenAt, seen)
        }.value
        guard let looked else { return nil }
        lastSeen = looked
        return looked.1
    }

    private nonisolated static func pixels(of jpeg: Data) -> HandTrialPixels? {
        guard
            let source = CGImageSourceCreateWithData(jpeg as CFData, nil),
            let image = CGImageSourceCreateImageAtIndex(source, 0, nil),
            let colors = CGColorSpace(name: CGColorSpace.sRGB)
        else { return nil }
        var rgba = [UInt8](repeating: 0, count: image.width * image.height * 4)
        let drawn = rgba.withUnsafeMutableBytes { bytes in
            guard let context = CGContext(
                data: bytes.baseAddress,
                width: image.width,
                height: image.height,
                bitsPerComponent: 8,
                bytesPerRow: image.width * 4,
                space: colors,
                bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
            ) else { return false }
            context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
            return true
        }
        return drawn ? HandTrialPixels(width: image.width, height: image.height, rgba: rgba) : nil
    }

    private func pause(_ duration: Duration) async throws {
        try await Task.sleep(for: duration)
        if let captureProblem { throw HandTrialProblem(words: captureProblem) }
    }

    private func wait(upTo limit: Duration, until happened: () -> Bool) async throws -> Bool {
        let clock = ContinuousClock()
        let end = clock.now + limit
        while !happened() {
            guard clock.now < end else { return false }
            try await pause(Timing.glance)
        }
        return true
    }

    private func deliver(_ jpeg: Data) async -> String? {
        do {
            _ = try await api.http.send(DeviceRequest(method: "POST", path: "attachments", body: jpeg, contentType: "image/jpeg", idleTimeout: 10))
            return "服务器的回答和预想的不一样"
        } catch let DeviceAPIError.server(status, code, _) {
            return status == 415 && code == Self.readThenRefused ? nil : "HTTP \(status) \(code ?? "")"
        } catch {
            let failure = error as NSError
            return "\(failure.domain) \(failure.code)"
        }
    }

    private func save() {
        guard let ledger, let data = try? JSONEncoder().encode(ledger) else { return }
        UserDefaults.standard.set(data, forKey: Self.savedLedger)
    }

    private func notify() async {
        guard ledger?.ending != .stoppedByOwner else { return }
        let content = UNMutableNotificationContent()
        content.title = ledger?.ending == .finished ? "点手机试验做完了" : "点手机试验停了"
        content.body = "回 Himawari 看结果，把结果页截图发到聊天里。"
        try? await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "hand-trial", content: content, trigger: nil))
    }
}
#endif
