#if os(iOS) && canImport(ScreenCaptureKit)
import CallKit
import Foundation
import HimawariActions
import HimawariCore
import HimawariListenUI
import UIKit
@preconcurrency import UserNotifications

@available(iOS 27.0, *)
@MainActor
final class PhoneErrandHost: PhoneErrandRunning {
    private static let routeName = "phone-errand-route.json"
    private static let comeBackId = "phone-errand.come-back"
    private static let newsId = "phone-errand.news"
    private static let comesBackWithin: TimeInterval = 120
    private static let sharesWithin: TimeInterval = 120
    private static let lastMoments: TimeInterval = 5

    private let server: any PhoneErrandServer
    private let store: any LocalStore
    private let talking: @MainActor () -> Bool
    private var underWay = false
    private var handBack: Task<Void, Never>?

    init(server: any PhoneErrandServer, store: any LocalStore, talking: @escaping @MainActor () -> Bool) {
        self.server = server
        self.store = store
        self.talking = talking
        Task { await PhoneErrandActivities.endAll() }
    }

    func run(_ task: PhoneErrandTask) async throws -> JSONObject {
        guard !underWay else { return PhoneErrandTold.stopped("busy") }
        underWay = true
        defer { underWay = false }
        let version = Self.appVersion
        guard task.again || !route.isPaused(appVersion: version) else { return PhoneErrandTold.stopped("paused", why: route.end) }
        handBack?.cancel()
        Self.takeBackNews()
        let sitting = PhoneErrandSitting(task: task, server: server) { [weak self] in await self?.waitUntilOnScreen(before: task.expiry) ?? false }
        let report: PhoneLookUpReport
        let trouble: PhoneHandTrouble?
        var card: PhoneErrandCardNews?
        do {
            guard !talking(), !PhoneCallWatch.onCall else { throw PhoneErrandOver(end: .phoneCall) }
            guard await waitUntilOnScreen(before: task.expiry) else { throw PhoneErrandOver(end: .notShared) }
            let opened = await PhoneErrandActivities.begin(app: task.app, PhoneErrandWords.waking, until: task.expiry)
            sitting.left = { if !opened.isShown { await Self.tellNews(title: L.text("errand.begun.title"), body: L.text("errand.begun.body")) } }
            (report, trouble) = await sitting.run(sharesWithin: Self.sharesWithin)
            card = await giveBack(PhoneErrandLiveState(over: report.result, because: PhoneErrandWords.because), card: opened)
        } catch let over as PhoneErrandOver {
            (report, trouble) = (PhoneLookUpReport(ended: over.end), nil)
        }
        var health = route
        health.note(report.end, appVersion: version)
        route = health
        await keep(PhoneErrandNumbers(report, appVersion: version, boardVersion: sitting.boardVersion, trouble: trouble, card: card), for: task.id)
        return PhoneErrandTold.done(report, why: trouble?.problem.rawValue)
    }

    private func giveBack(_ state: PhoneErrandLiveState, card: PhoneErrandCardNews) async -> PhoneErrandCardNews {
        if UIApplication.shared.applicationState == .active {
            await PhoneErrandActivities.endAll()
            return card
        }
        let told = await PhoneErrandActivities.finish(state)
        if !told { await Self.tellNews(title: state.phase.title, body: state.line) }
        handBack = Task { await Self.keepHandedBack() }
        return card.isShown && !told ? .takenAway : card
    }

    private static func keepHandedBack() async {
        let until = Date().addingTimeInterval(PhoneErrandActivities.keptAfter)
        let application = UIApplication.shared
        let awake = application.beginBackgroundTask()
        defer { application.endBackgroundTask(awake) }
        while Date() < until, application.applicationState != .active, application.backgroundTimeRemaining > lastMoments {
            do { try await Task.sleep(for: .seconds(1)) } catch { return }
        }
        if Date() < until, application.applicationState != .active {
            await PhoneErrandActivities.leaveOnLockScreen(until: until)
        } else {
            await PhoneErrandActivities.endAll()
            takeBackNews()
        }
    }

    private static func tellNews(title: String, body: String) async {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        try? await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: newsId, content: content, trigger: nil))
    }

    private static func takeBackNews() {
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [newsId])
    }

    private var route: PhoneRouteHealth {
        get { store.read(Self.routeName).flatMap { try? JSONDecoder().decode(PhoneRouteHealth.self, from: $0) } ?? PhoneRouteHealth() }
        set { try? store.write(Self.routeName, try? JSONEncoder().encode(newValue)) }
    }

    private static var appVersion: String {
        let info = Bundle.main.infoDictionary
        let version = info?["CFBundleShortVersionString"] as? String ?? "0"
        return "\(version) (\(info?["CFBundleVersion"] as? String ?? "0"))"
    }

    private func keep(_ numbers: PhoneErrandNumbers, for actionId: String) async {
        for _ in 0 ..< 3 {
            do {
                return try await server.keepPhoneErrandNumbers(actionId, numbers)
            } catch {
                try? await Task.sleep(for: .seconds(1))
            }
        }
    }

    private func waitUntilOnScreen(before expiry: Date) async -> Bool {
        if UIApplication.shared.applicationState == .active { return true }
        let content = UNMutableNotificationContent()
        content.title = L.text("errand.comeBack.title")
        content.body = L.text("errand.comeBack.body")
        content.sound = .default
        let center = UNUserNotificationCenter.current()
        try? await center.add(UNNotificationRequest(identifier: Self.comeBackId, content: content, trigger: nil))
        let limit = min(expiry, Date().addingTimeInterval(Self.comesBackWithin))
        while UIApplication.shared.applicationState != .active, Date() < limit { try? await Task.sleep(for: .milliseconds(300)) }
        center.removePendingNotificationRequests(withIdentifiers: [Self.comeBackId])
        center.removeDeliveredNotifications(withIdentifiers: [Self.comeBackId])
        return UIApplication.shared.applicationState == .active
    }
}

@available(iOS 27.0, *)
@MainActor
private final class PhoneErrandSitting {
    private let task: PhoneErrandTask
    private let server: any PhoneErrandServer
    private let comesBack: @MainActor () async -> Bool
    private let window = OwnWindow()
    private let board = PhoneHandBoard()
    private let recorder = ScreenRecorder()
    private let calls = PhoneCallWatch()
    private var errand: PhoneErrand?
    private var watching: [any NSObjectProtocol] = []
    private var calledOff = false
    var left: (@MainActor () async -> Void)?

    var boardVersion: String? { board.version }

    init(task: PhoneErrandTask, server: any PhoneErrandServer, comesBack: @escaping @MainActor () async -> Bool) {
        self.task = task
        self.server = server
        self.comesBack = comesBack
    }

    func run(sharesWithin: TimeInterval) async -> (PhoneLookUpReport, PhoneHandTrouble?) {
        let report: PhoneLookUpReport
        PhoneErrandCommandCenter.shared.stop = { [weak self] in self?.callOff() }
        do {
            try await board.connect()
            report = try await share(within: sharesWithin)
        } catch let trouble as PhoneHandTrouble {
            await clear()
            return (PhoneLookUpReport(ended: .boardGone), trouble)
        } catch let over as PhoneErrandOver {
            report = PhoneLookUpReport(ended: over.end, tally: await errand?.tally ?? PhoneErrandTally())
        } catch {
            report = PhoneLookUpReport(ended: .noPictures, tally: await errand?.tally ?? PhoneErrandTally())
        }
        let trouble = report.end == .boardGone ? board.trouble : nil
        await clear()
        return (report, trouble)
    }

    private func share(within limit: TimeInterval) async throws -> PhoneLookUpReport {
        guard let face = Self.face else { throw PhoneErrandOver(end: .noPictures) }
        let time = HostTime()
        let errand = PhoneErrand(hand: board, window: window, face: face, time: time)
        self.errand = errand
        board.gone = { [weak self] in self?.stop(.boardGone) }
        calls.began = { [weak self] in self?.stop(.phoneCall) }
        guard !calledOff else { throw PhoneErrandOver(end: .ownerStopped) }
        guard await comesBack() else { throw PhoneErrandOver(end: .notShared) }
        await PhoneErrandActivities.tell(PhoneErrandWords.aiming)
        try await errand.feel()
        await PhoneErrandActivities.tell(PhoneErrandWords.share)
        recorder.choose()
        let late = Task { [recorder] in
            try? await Task.sleep(for: .seconds(limit))
            if !Task.isCancelled { await recorder.stop() }
        }
        defer { late.cancel() }
        for await piece in recorder.news {
            switch piece {
            case .began:
                late.cancel()
                return await look(with: errand, time: time)
            case .notShared, .stopped: throw PhoneErrandOver(end: .notShared)
            case .screen, .unchanged: continue
            }
        }
        throw PhoneErrandOver(end: .notShared)
    }

    private func look(with errand: PhoneErrand, time: HostTime) async -> PhoneLookUpReport {
        let seconds = max(0, task.seconds(from: Date()))
        await PhoneErrandActivities.tell(PhoneErrandWords.opening(task.app))
        await left?()
        watchTheOwner()
        let feeding = Task { [recorder] in
            for await piece in recorder.news {
                switch piece {
                case let .screen(screen): await errand.see(screen)
                case let .unchanged(moment): await errand.seeNothingNew(at: moment)
                case .stopped: await errand.stop(.recordingStopped)
                case .began, .notShared: continue
                }
            }
        }
        defer { feeding.cancel() }
        let eyes = PhoneErrandEyes(actionId: task.id, server: server) { ($0 as? RecordedScreen)?.picture() }
        let look = PhoneLookUp(errand: errand, eyes: eyes, time: time) { await PhoneErrandActivities.tell($0) }
        return await look.run(until: time.now + seconds)
    }

    private func watchTheOwner() {
        for (name, end) in [
            (UIApplication.willEnterForegroundNotification, PhoneErrandEnd.ownerStopped),
            (UIApplication.protectedDataWillBecomeUnavailableNotification, .locked),
            (UIApplication.willTerminateNotification, .ownerStopped),
        ] {
            watching.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.stop(end) }
            })
        }
    }

    private func callOff() {
        calledOff = true
        stop(.ownerStopped)
    }

    private func stop(_ end: PhoneErrandEnd) {
        Task { [errand] in await errand?.stop(end) }
    }

    private func clear() async {
        for one in watching { NotificationCenter.default.removeObserver(one) }
        watching = []
        calls.began = nil
        PhoneErrandCommandCenter.shared.stop = nil
        board.leave()
        await recorder.stop()
    }

    private static var face: ScreenFace? {
        let window = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first
        guard let window else { return nil }
        return ScreenFace(
            width: window.bounds.width,
            height: window.bounds.height,
            untouchableTop: window.safeAreaInsets.top,
            untouchableBottom: window.safeAreaInsets.bottom
        )
    }
}

@MainActor
private final class PhoneCallWatch: NSObject, @preconcurrency CXCallObserverDelegate {
    var began: (@MainActor () -> Void)?
    private let observer = CXCallObserver()

    static var onCall: Bool { CXCallObserver().calls.contains { !$0.hasEnded } }

    override init() {
        super.init()
        observer.setDelegate(self, queue: .main)
    }

    func callObserver(_ callObserver: CXCallObserver, callChanged call: CXCall) {
        if !call.hasEnded { began?() }
    }
}
#endif
