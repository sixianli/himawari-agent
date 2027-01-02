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
    private nonisolated static let pathsName = "phone-errand-paths.json"
    private static let comeBackId = "phone-errand.come-back"
    private static let newsId = "phone-errand.news"
    private static let comesBackWithin: TimeInterval = 120
    private static let sharesWithin: TimeInterval = 120
    private static let lastMoments: TimeInterval = 5

    private let server: any PhoneErrandServer
    private let store: any LocalStore
    private let sharing: PhoneSharingChoice
    private let share: ScreenShare
    private let talking: @MainActor () -> Bool
    private var underWay = false
    private var sitting: PhoneErrandSitting?
    private var handBack: Task<Void, Never>?
    private var watching: (any NSObjectProtocol)?

    init(server: any PhoneErrandServer, store: any LocalStore, sharing: PhoneSharingChoice, talking: @escaping @MainActor () -> Bool) {
        self.server = server
        self.store = store
        self.sharing = sharing
        self.talking = talking
        share = ScreenShare(choice: sharing)
        share.ended = { await PhoneErrandActivities.endResting() }
        sharing.turnedOff = { [weak self] in Task { await self?.stopSharingIfUnwatched() } }
        PhoneErrandCommandCenter.shared.stop = { [weak self] in await self?.stop() }
        watching = NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.showSharing() }
        }
        Task { await PhoneErrandActivities.endAll() }
    }

    private func stop() async {
        if let sitting { sitting.callOff() } else { await share.end("stopped by the owner") }
    }

    private func stopSharingIfUnwatched() async {
        if !underWay { await share.end("turned off") }
    }

    private func showSharing() {
        guard share.isOn, !underWay, handBack == nil else { return }
        Task { await PhoneErrandActivities.rest() }
    }

    func run(_ task: PhoneErrandTask) async throws -> JSONObject {
        guard !underWay else { return PhoneErrandTold.stopped("busy") }
        underWay = true
        defer { underWay = false }
        let version = Self.appVersion
        guard task.again || !route.isPaused(appVersion: version) else { return PhoneErrandTold.stopped("paused", why: route.end) }
        handBack?.cancel()
        handBack = nil
        Self.takeBackNews()
        let again = share.isOn
        let sitting = PhoneErrandSitting(task: task, server: server, share: share, paths: paths) { [store] book in
            try? store.write(Self.pathsName, try? JSONEncoder().encode(book))
        } isProven: { [weak self] board in
            self?.route.handIsProven(at: Date(), appVersion: version, boardVersion: board) ?? false
        } comesBack: { [weak self] in
            await self?.waitUntilOnScreen(before: task.expiry) ?? false
        }
        self.sitting = sitting
        defer { self.sitting = nil }
        let report: PhoneLookUpReport
        let trouble: PhoneHandTrouble?
        var card: PhoneErrandCardNews?
        do {
            guard !talking(), !PhoneCallWatch.onCall else { throw PhoneErrandOver(end: .phoneCall) }
            let startsAnywhere = again && route.handIsProven(at: Date(), appVersion: version, boardVersion: nil) && UIApplication.shared.isProtectedDataAvailable
            if !startsAnywhere {
                guard await waitUntilOnScreen(before: task.expiry) else { throw PhoneErrandOver(end: .notShared) }
            }
            let opened = await PhoneErrandActivities.begin(app: task.app, PhoneErrandWords.waking, until: task.expiry, inFront: UIApplication.shared.applicationState == .active)
            sitting.left = { if !opened.isShown { await Self.tellNews(title: L.text("errand.begun.title"), body: L.text("errand.begun.body")) } }
            (report, trouble) = await sitting.run(sharesWithin: Self.sharesWithin)
            await share.rest()
            card = await giveBack(PhoneErrandLiveState(over: report.result, because: PhoneErrandWords.because), card: opened)
        } catch let over as PhoneErrandOver {
            (report, trouble) = (PhoneLookUpReport(ended: over.end), nil)
        }
        var health = route
        health.note(report, appVersion: version, boardVersion: sitting.boardVersion, at: Date())
        route = health
        let shared = PhoneErrandSharingNumbers(again: again, proven: sitting.proven, earlier: sharing.ended)
        sharing.ended = nil
        await keep(PhoneErrandNumbers(report, appVersion: version, boardVersion: sitting.boardVersion, trouble: trouble, card: card, times: sitting.times, sharing: shared), for: task.id)
        return PhoneErrandTold.done(report, why: trouble?.problem.rawValue)
    }

    private func giveBack(_ state: PhoneErrandLiveState, card: PhoneErrandCardNews) async -> PhoneErrandCardNews {
        if UIApplication.shared.applicationState == .active {
            await settleCard()
            return card
        }
        let told = await PhoneErrandActivities.finish(state)
        if !told { await Self.tellNews(title: state.phase.title, body: state.line) }
        handBack = Task { [weak self] in await self?.keepHandedBack() }
        return card.isShown && !told ? .takenAway : card
    }

    private func settleCard() async {
        if share.isOn { await PhoneErrandActivities.rest() } else { await PhoneErrandActivities.endAll() }
    }

    private func keepHandedBack() async {
        let until = Date().addingTimeInterval(PhoneErrandActivities.keptAfter)
        let application = UIApplication.shared
        let awake = application.beginBackgroundTask()
        defer { application.endBackgroundTask(awake) }
        while Date() < until, application.applicationState != .active, share.isOn || application.backgroundTimeRemaining > Self.lastMoments {
            do { try await Task.sleep(for: .seconds(1)) } catch { return }
        }
        handBack = nil
        if share.isOn || application.applicationState == .active || Date() >= until {
            await settleCard()
            if application.applicationState == .active { Self.takeBackNews() }
        } else {
            await PhoneErrandActivities.leaveOnLockScreen(until: until)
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

    private var paths: PhoneRouteBook {
        store.read(Self.pathsName).flatMap { try? JSONDecoder().decode(PhoneRouteBook.self, from: $0) } ?? PhoneRouteBook()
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
    private let share: ScreenShare
    private let paths: PhoneRouteBook
    private let keepPaths: @Sendable (PhoneRouteBook) -> Void
    private let isProven: @MainActor (String?) -> Bool
    private let comesBack: @MainActor () async -> Bool
    private let window = OwnWindow()
    private let board = PhoneHandBoard()
    private let calls = PhoneCallWatch()
    private let time = HostTime()
    let times = PhoneErrandTimes()
    private var errand: PhoneErrand?
    private var watching: [any NSObjectProtocol] = []
    private var feeding: Task<Void, Never>?
    private var calledOff = false
    private(set) var proven = false
    var left: (@MainActor () async -> Void)?

    var boardVersion: String? { board.version }

    init(
        task: PhoneErrandTask,
        server: any PhoneErrandServer,
        share: ScreenShare,
        paths: PhoneRouteBook,
        keepPaths: @escaping @Sendable (PhoneRouteBook) -> Void,
        isProven: @escaping @MainActor (String?) -> Bool,
        comesBack: @escaping @MainActor () async -> Bool
    ) {
        self.task = task
        self.server = server
        self.share = share
        self.paths = paths
        self.keepPaths = keepPaths
        self.isProven = isProven
        self.comesBack = comesBack
    }

    func run(sharesWithin: TimeInterval) async -> (PhoneLookUpReport, PhoneHandTrouble?) {
        let report: PhoneLookUpReport
        do {
            try await timed(.wake) { try await board.connect() }
            report = try await workPhone(sharesWithin: sharesWithin)
        } catch let trouble as PhoneHandTrouble {
            clear()
            return calledOff ? (PhoneLookUpReport(ended: .ownerStopped), nil) : (PhoneLookUpReport(ended: .boardGone), trouble)
        } catch let over as PhoneErrandOver {
            report = PhoneLookUpReport(ended: over.end, tally: await errand?.tally ?? PhoneErrandTally())
        } catch {
            report = PhoneLookUpReport(ended: .noPictures, tally: await errand?.tally ?? PhoneErrandTally())
        }
        let trouble = report.end == .boardGone ? board.trouble : nil
        clear()
        return (report, trouble)
    }

    private func timed<T>(_ part: PhoneErrandTimes.Part, _ work: () async throws -> T) async rethrows -> T {
        let began = time.now
        defer { times.add(part, time.now - began) }
        return try await work()
    }

    private func workPhone(sharesWithin limit: TimeInterval) async throws -> PhoneLookUpReport {
        guard let face = Self.face else { throw PhoneErrandOver(end: .noPictures) }
        board.gone = { [weak self] in self?.stop(.boardGone) }
        calls.began = { [weak self] in self?.stop(.phoneCall) }
        proven = isProven(board.version)
        return try await PhoneErrandRounds.run(time: time, lasting: { [task] in task.seconds(from: Date()) }) { @MainActor round, earlier in
            try await look(round: round, after: earlier, sharesWithin: limit, on: face)
        }
    }

    private func look(round: Int, after earlier: PhoneLookUpReport?, sharesWithin limit: TimeInterval, on face: ScreenFace) async throws -> PhoneLookUp {
        stopWatchingTheOwner()
        let screen = ScreenInUse()
        let errand = PhoneErrand(hand: board, window: window, screen: screen, face: face, time: time, times: times, tally: earlier?.tally ?? PhoneErrandTally())
        self.errand = errand
        guard !calledOff else { throw PhoneErrandOver(end: .ownerStopped) }
        if round == 0, !proven {
            guard await comesBack() else { throw PhoneErrandOver(end: .notShared) }
            await PhoneErrandActivities.tell(PhoneErrandWords.aiming)
            try await timed(.feel) { try await errand.feel() }
        }
        let recorder: ScreenRecorder
        if round > 1 { await share.end("no pictures") }
        if let kept = await share.watchAgain() {
            recorder = kept
        } else {
            guard await comesBack() else { throw PhoneErrandOver(end: .notShared) }
            await PhoneErrandActivities.tell(PhoneErrandWords.share)
            recorder = try await timed(.share) { try await share.ask(within: limit) }
        }
        screen.recorder = recorder
        if let end = await errand.end { throw PhoneErrandOver(end: end) }
        return await look(with: errand, through: recorder, on: face, after: earlier)
    }

    private func look(with errand: PhoneErrand, through recorder: ScreenRecorder, on face: ScreenFace, after earlier: PhoneLookUpReport?) async -> PhoneLookUp {
        await PhoneErrandActivities.tell(PhoneErrandWords.opening(task.app), watching: true)
        await left?()
        watchTheOwner()
        feeding?.cancel()
        feeding = Task { [news = recorder.news] in
            for await piece in news {
                switch piece {
                case let .screen(screen): await errand.see(screen)
                case let .unchanged(moment): await errand.seeNothingNew(at: moment)
                case let .stopped(byOwner): await errand.stop(byOwner ? .ownerStopped : .recordingStopped)
                case .began, .notShared: continue
                }
            }
        }
        let eyes = PhoneErrandEyes(actionId: task.id, server: server, times: times) { ($0 as? RecordedScreen)?.picture() }
        let door = PhoneLinkDoor(link: task.link) { await Self.openAppLink($0) }
        return PhoneLookUp(
            errand: errand,
            eyes: eyes,
            routes: PhoneRoutes(paths, app: task.app, face: face, save: keepPaths),
            app: PhoneAppToOpen(name: task.app, note: PhoneErrandWords.opening(task.app), door: door),
            time: time,
            proven: proven || earlier != nil,
            after: earlier
        ) { await PhoneErrandActivities.tell($0, watching: true) }
    }

    private static func openAppLink(_ link: URL) async -> Bool {
        guard UIApplication.shared.applicationState == .active else { return false }
        return await UIApplication.shared.open(link, options: [.universalLinksOnly: true])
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

    func callOff() {
        calledOff = true
        if errand == nil { board.leave() } else { stop(.ownerStopped) }
    }

    private func stop(_ end: PhoneErrandEnd) {
        Task { [errand] in await errand?.stop(end) }
    }

    private func stopWatchingTheOwner() {
        for one in watching { NotificationCenter.default.removeObserver(one) }
        watching = []
    }

    private func clear() {
        stopWatchingTheOwner()
        feeding?.cancel()
        calls.began = nil
        board.leave()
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

@available(iOS 27.0, *)
private final class ScreenInUse: SharedScreen, @unchecked Sendable {
    private let lock = NSLock()
    private var using: ScreenRecorder?

    var recorder: ScreenRecorder? {
        get { lock.withLock { using } }
        set { lock.withLock { using = newValue } }
    }

    var isShowing: Bool { recorder?.isShowing ?? false }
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
