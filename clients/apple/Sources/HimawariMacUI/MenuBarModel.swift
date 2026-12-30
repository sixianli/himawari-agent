#if os(macOS)
import AppKit
import Foundation
import HimawariChat
import HimawariCore
import HimawariShell
import Observation

struct RunningWork: Identifiable, Equatable, Sendable {
    let id: String
    let title: String
    let progress: DeviceProgress?
    let progressLabel: String?

    init(id: String, title: String, progress: DeviceProgress?, progressLabel: String?) {
        self.id = id
        self.title = title
        self.progress = progress
        self.progressLabel = progressLabel
    }
}

@MainActor
protocol MacWorkControl: AnyObject {
    func stop(_ workId: String) async
}

@MainActor
@Observable
final class MenuBarModel {
    let app: AppModel
    let settings: MacSettingsStore
    let chrome: MacChromeModel
    private(set) var home: HomeSnapshot?
    private(set) var running: [RunningWork] = []
    private(set) var shortcutState: GlobalShortcut.State?
    private(set) var notices = PendingNotifications()
    @ObservationIgnored var showNotice: ((DeviceNotification) -> Void)?
    @ObservationIgnored var removeNotice: ((String) -> Void)?
    @ObservationIgnored weak var work: MacWorkControl?
    @ObservationIgnored private var refreshTask: Task<Void, Never>?
    @ObservationIgnored private var serverActions: [DeviceActionSummary] = []
    @ObservationIgnored private var localProgress: [String: DeviceProgress] = [:]
    @ObservationIgnored private var demoShowsStop = false
    @ObservationIgnored private var hasBoundStore = false

    init(app: AppModel, settings: MacSettingsStore) {
        self.app = app
        self.settings = settings
        chrome = MacChromeModel(api: app.api)
        followDeviceStore()
    }

    init(demo app: AppModel, settings: MacSettingsStore, chrome: MacChromeModel? = nil, home: HomeSnapshot?, running: [RunningWork], shortcut: GlobalShortcut.State?, notices: [DeviceNotification] = []) {
        self.app = app
        self.settings = settings
        self.chrome = chrome ?? MacChromeModel(demo: .notInstalled)
        self.home = home
        self.running = running
        shortcutState = shortcut
        demoShowsStop = true
        var pending = PendingNotifications()
        for notice in notices { pending.deliver(notice) }
        self.notices = pending
        followDeviceStore()
    }

    var awaitingCount: Int { home?.knownAwaitingCount ?? app.actions?.waitingCount ?? 0 }

    var shownNotices: [DeviceNotification] {
        let pressing = mostPressing?.key
        return notices.items.filter { $0.homeKey == nil || $0.homeKey != pressing }
    }

    func receive(_ event: DeviceStreamEvent) {
        switch event {
        case let .notificationDeliver(notice):
            if notices.deliver(notice) { showNotice?(notice) }
            if notice.homeKey != nil { Task { await refresh() } }
        case let .notificationWithdraw(id):
            let gone = notices.withdraw(id)
            removeNotice?(id)
            if gone?.homeKey != nil { Task { await refresh() } }
        default:
            break
        }
    }

    private func followDeviceStore() {
        app.onDeviceStoreChange = { [weak self] in self?.deviceStoreChanged(to: $0) }
        if let store = app.deviceStore { deviceStoreChanged(to: store) }
    }

    private func deviceStoreChanged(to store: FileLocalStore?) {
        guard hasBoundStore else {
            if let store {
                notices.remember(in: store)
                hasBoundStore = true
            }
            return
        }
        for notice in notices.items { removeNotice?(notice.id) }
        notices = store.map { PendingNotifications(rememberingIn: $0) } ?? PendingNotifications()
    }

    var mostPressing: HomeItem? { home?.mostPressing }

    func shortcutChanged(_ state: GlobalShortcut.State?) {
        shortcutState = state
    }

    var activeShortcutLabel: String? {
        if case let .active(shortcut) = shortcutState { return GlobalShortcut.label(shortcut) }
        return nil
    }

    func startRefreshing() {
        refreshTask?.cancel()
        refreshTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                await refresh()
                let seconds = app.configuration.map { TimeInterval($0.heartbeatSeconds) } ?? 30
                try? await Task.sleep(for: .seconds(max(seconds, 1)))
            }
        }
    }

    func refresh() async {
        guard app.phase == .active else {
            home = nil
            running = []
            return
        }
        let locale = AnswerLocale.matching(preferredLanguages: Locale.preferredLanguages).rawValue
        async let homeRead: Void = readHome(locale: locale)
        if let actions = try? await app.api.deviceActions() {
            serverActions = actions
            rebuildRunning()
        }
        await homeRead
    }

    private func readHome(locale: String) async {
        if let snapshot = try? await app.api.home(locale: locale) { home = snapshot }
    }

    func report(progress: DeviceProgress?, for actionId: String) {
        localProgress[actionId] = progress
        rebuildRunning()
    }

    private func rebuildRunning() {
        running = serverActions.filter(\.isRunning).map { action in
            let progress = localProgress[action.id]
            return RunningWork(
                id: action.id,
                title: DetailLocale.pick(action.detail) ?? "",
                progress: progress,
                progressLabel: progress.map { L.format("panel.progress", $0.done, $0.total) }
            )
        }
    }

    var canStop: Bool { work != nil || demoShowsStop }

    func stop(_ workId: String) {
        Task { await work?.stop(workId) }
    }
}
#endif
