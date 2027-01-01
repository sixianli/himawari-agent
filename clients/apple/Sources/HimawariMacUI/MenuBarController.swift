#if os(macOS)
import AppKit
import HimawariChat
import HimawariCore
import HimawariDesign
import HimawariShell
import SwiftUI
import UserNotifications

@MainActor
final class MenuBarController: NSObject, NSWindowDelegate, NSDraggingDestination, NSMenuDelegate {
    let model: MenuBarModel
    private let statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private let statusMenu = NSMenu()
    private let inputBar: InputBarWindow
    private let notices = ResultNotices()
    private var shortcut: GlobalShortcut?
    private var signInWindow: NSWindow?
    private var observation: Task<Void, Never>?
    private let messages: MessagesSensor
    private let presence: PresenceSensor
    private var wasSignedIn = false
    private var shownLook = Looks.shared.shown
    var openMain: () -> Void = {}
    var openSettingsWindow: () -> Void = {}
    var openAwaiting: () -> Void = {}

    init(model: MenuBarModel, mainThread: @escaping @MainActor () async throws -> String) {
        self.model = model
        inputBar = InputBarWindow(model: InputBarModel(
            api: model.app.api,
            chat: { [weak app = model.app] in app?.chat },
            mainThread: mainThread,
            limits: { [weak app = model.app] in app?.configuration?.attachments }
        ), keepsSecret: SecretKeeping.form(api: model.app.api, confirmKey: model.app.confirmKey))
        messages = MessagesSensor(settings: model.settings, app: model.app)
        presence = PresenceSensor(app: model.app)
        super.init()
        configureStatusItem()
        inputBar.openMain = { [weak self] in self?.openMain() }
        shortcut = GlobalShortcut { [weak self] in self?.summonInputBar() }
        applyShortcut(model.settings.settings.shortcut)
        model.settings.onShortcutChange = { [weak self] in self?.applyShortcut($0) }
        notices.prepare()
        notices.openNotice = { [weak self] in self?.openMain() }
        model.showNotice = { [weak self] in self?.notices.show($0) }
        model.removeNotice = { [weak self] in self?.notices.withdraw($0) }
        model.app.onDeviceNotification = { [weak model] in model?.receive($0) }
        model.startRefreshing()
        messages.start()
        presence.start()
        observeBadge()
        if model.app.phase != .active { showSignIn() }
    }

    private func applyShortcut(_ value: KeyShortcut) {
        model.shortcutChanged(shortcut?.register(value))
    }

    private func configureStatusItem() {
        guard let button = statusItem.button else { return }
        button.image = Self.lookImage()
        button.imagePosition = .imageLeading
        button.setAccessibilityLabel(L.text("app.name"))
        button.window?.registerForDraggedTypes([.fileURL])
        button.window?.delegate = self
        statusMenu.delegate = self
        statusMenu.autoenablesItems = false
        statusItem.menu = statusMenu
    }

    private func observeBadge() {
        observation = Task { [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                updateBadge(model.awaitingCount)
                showLook()
                let signedIn = model.app.phase == .active
                statusItem.isVisible = signedIn
                if signedIn { signInWindow?.close() }
                if signedIn && !wasSignedIn { openMain() }
                wasSignedIn = signedIn
                await withCheckedContinuation { continuation in
                    withObservationTracking {
                        _ = self.model.awaitingCount
                        _ = self.model.app.phase
                        _ = Looks.shared.shown
                    } onChange: {
                        continuation.resume()
                    }
                }
            }
        }
    }

    private func showLook() {
        guard shownLook != Looks.shared.shown else { return }
        shownLook = Looks.shared.shown
        statusItem.button?.image = Self.lookImage()
    }

    private func updateBadge(_ count: Int) {
        NSApp.dockTile.badgeLabel = count > 0 ? String(count) : nil
        guard let button = statusItem.button else { return }
        if count > 0 {
            button.attributedTitle = NSAttributedString(string: String(count), attributes: [
                .font: NSFont.systemFont(ofSize: DesignTokens.TypeScale.badge.size, weight: .bold),
                .foregroundColor: NSColor(DesignTokens.Colors.badge.color),
            ])
        } else {
            button.title = ""
        }
    }

    static func lookImage() -> NSImage {
        let renderer = ImageRenderer(content: LookBadge(size: DesignTokens.Mac.statusIcon))
        renderer.scale = NSScreen.main?.backingScaleFactor ?? 2
        let image = renderer.nsImage ?? NSImage()
        image.isTemplate = false
        return image
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        Task { await model.refresh() }
        menu.removeAllItems()
        for work in model.running {
            let line = menu.addItem(withTitle: L.format("menu.running", work.title), action: nil, keyEquivalent: "")
            line.isEnabled = false
            if model.canStop {
                let stop = menu.addItem(withTitle: L.text("panel.stop"), action: #selector(stopWork(_:)), keyEquivalent: "")
                stop.target = self
                stop.representedObject = work.id
            }
        }
        if model.awaitingCount > 0 {
            menu.addItem(withTitle: L.format("menu.awaiting", model.awaitingCount), action: #selector(showAwaiting), keyEquivalent: "").target = self
        }
        if menu.numberOfItems > 0 { menu.addItem(.separator()) }
        let talk = menu.addItem(withTitle: L.text("menu.talk"), action: #selector(talkFromMenu), keyEquivalent: "")
        talk.target = self
        if case let .active(shortcut) = model.shortcutState { Self.apply(shortcut, to: talk) }
        menu.addItem(withTitle: L.text("menu.open"), action: #selector(openMainFromMenu), keyEquivalent: "").target = self
        menu.addItem(.separator())
        menu.addItem(withTitle: L.text("menu.settings"), action: #selector(openSettings), keyEquivalent: ",").target = self
        menu.addItem(withTitle: L.text("menu.quit"), action: #selector(quit), keyEquivalent: "q").target = self
    }

    static func apply(_ shortcut: KeyShortcut, to item: NSMenuItem) {
        let key = shortcut.key == "space" ? " " : shortcut.key.lowercased()
        guard key.count == 1 else { return }
        item.keyEquivalent = key
        var flags: NSEvent.ModifierFlags = []
        if shortcut.modifiers & KeyShortcut.commandModifier != 0 { flags.insert(.command) }
        if shortcut.modifiers & KeyShortcut.optionModifier != 0 { flags.insert(.option) }
        if shortcut.modifiers & KeyShortcut.shiftModifier != 0 { flags.insert(.shift) }
        if shortcut.modifiers & KeyShortcut.controlModifier != 0 { flags.insert(.control) }
        item.keyEquivalentModifierMask = flags
    }

    @objc private func stopWork(_ sender: NSMenuItem) {
        guard let id = sender.representedObject as? String else { return }
        model.stop(id)
    }

    @objc private func showAwaiting() {
        openAwaiting()
    }

    @objc private func talkFromMenu() {
        summonInputBar()
    }

    @objc private func openMainFromMenu() {
        openMain()
    }

    func summonInputBar(files: [URL] = []) {
        guard model.app.phase == .active else {
            showSignIn()
            return
        }
        let snapshot = files.isEmpty
            ? ContextReader.snapshot(seesFrontmost: model.settings.settings.seesFrontmost, excluding: Bundle.main.bundleIdentifier)
            : ContextSnapshot()
        inputBar.show(snapshot: snapshot, seesFrontmost: model.settings.settings.seesFrontmost, files: files)
    }

    @objc func openSettings() {
        openSettingsWindow()
    }

    func showSignIn() {
        if signInWindow == nil {
            let window = NSWindow(contentViewController: NSHostingController(rootView: MacSignInWindow(model: model.app)))
            window.title = L.text("app.name")
            window.styleMask = [.titled, .closable]
            window.isReleasedWhenClosed = false
            signInWindow = window
        }
        NSApp.activate()
        signInWindow?.center()
        signInWindow?.makeKeyAndOrderFront(nil)
    }

    func windowWillClose(_ notification: Notification) {
        if (notification.object as? NSWindow) === signInWindow { signInWindow = nil }
    }

    @objc private func quit() {
        NSApp.terminate(nil)
    }

    func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        Self.fileURLs(sender).isEmpty ? [] : .link
    }

    func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        let urls = Self.fileURLs(sender)
        guard !urls.isEmpty else { return false }
        summonInputBar(files: urls)
        return true
    }

    static func fileURLs(_ info: NSDraggingInfo) -> [URL] {
        let options: [NSPasteboard.ReadingOptionKey: Any] = [.urlReadingFileURLsOnly: true]
        return (info.draggingPasteboard.readObjects(forClasses: [NSURL.self], options: options) as? [URL]) ?? []
    }
}

@MainActor
final class InputBarWindow {
    private let model: InputBarModel
    private let keepsSecret: KeepsSecret
    private var panel: InputPanel?
    var openMain: () -> Void = {}

    init(model: InputBarModel, keepsSecret: @escaping KeepsSecret) {
        self.model = model
        self.keepsSecret = keepsSecret
    }

    func show(snapshot: ContextSnapshot, seesFrontmost: Bool, files: [URL]) {
        model.begin(with: snapshot, seesFrontmost: seesFrontmost)
        if !files.isEmpty { model.add(files: files) }
        let panel = panel ?? makePanel()
        self.panel = panel
        if let screen = NSScreen.main {
            let frame = screen.visibleFrame
            panel.setFrameTopLeftPoint(NSPoint(x: frame.midX - DesignTokens.Mac.inputBarWidth / 2, y: frame.minY + frame.height * 0.62))
        }
        NSApp.activate()
        panel.makeKeyAndOrderFront(nil)
    }

    private func makePanel() -> InputPanel {
        let panel = InputPanel()
        panel.onClose = { [weak self] in self?.close() }
        let host = NSHostingView(rootView: InputBarView(
            model: model,
            submit: { [model] in model.send() },
            openMain: { [weak self] in
                self?.close()
                self?.openMain()
            },
            close: { [weak self] in self?.close() }
        )
        .environment(\.chatKeepsSecret, keepsSecret))
        host.sizingOptions = [.preferredContentSize]
        panel.contentView = host
        panel.staysOpen = { [weak model] in model?.keeping != nil }
        return panel
    }

    private func close() {
        model.close()
        panel?.orderOut(nil)
    }
}

final class InputPanel: NSPanel {
    var onClose: () -> Void = {}
    var staysOpen: () -> Bool = { false }

    init() {
        super.init(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel, .fullSizeContentView], backing: .buffered, defer: true)
        isFloatingPanel = true
        level = .floating
        backgroundColor = .clear
        isOpaque = false
        hasShadow = false
        hidesOnDeactivate = false
        isMovableByWindowBackground = true
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
    }

    override var canBecomeKey: Bool { true }

    override func cancelOperation(_ sender: Any?) {
        onClose()
    }

    override func resignKey() {
        super.resignKey()
        if !staysOpen() { onClose() }
    }
}

@MainActor
final class ResultNotices: NSObject, UNUserNotificationCenterDelegate {
    static let category = "himawari.mac.result"
    static let undo = "undo"
    static let reveal = "reveal"
    var undoHandler: ((String) -> Void)?

    func prepare() {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        center.setNotificationCategories([UNNotificationCategory(
            identifier: Self.category,
            actions: [
                UNNotificationAction(identifier: Self.undo, title: L.text("notice.undo")),
                UNNotificationAction(identifier: Self.reveal, title: L.text("notice.reveal"), options: [.foreground]),
            ],
            intentIdentifiers: []
        )])
        center.requestAuthorization(options: [.alert]) { _, _ in }
    }

    var openNotice: (() -> Void)?

    static func noticeIdentifier(_ id: String) -> String { "himawari.notice." + id }

    func show(_ notice: DeviceNotification) {
        let content = UNMutableNotificationContent()
        content.title = notice.title
        content.body = notice.body
        content.userInfo = ["noticeId": notice.id]
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: Self.noticeIdentifier(notice.id), content: content, trigger: nil))
    }

    func withdraw(_ id: String) {
        let center = UNUserNotificationCenter.current()
        center.removeDeliveredNotifications(withIdentifiers: [Self.noticeIdentifier(id)])
        center.removePendingNotificationRequests(withIdentifiers: [Self.noticeIdentifier(id)])
    }

    func announce(id: String, sentence: String, detail: String?, files: [URL], undoable: Bool) {
        let content = UNMutableNotificationContent()
        content.title = sentence
        if let detail { content.body = detail }
        content.userInfo = ["actionId": id, "files": files.map(\.path), "undoable": undoable]
        if !files.isEmpty || undoable { content.categoryIdentifier = Self.category }
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: id, content: content, trigger: nil))
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .list]
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let info = response.notification.request.content.userInfo
        let id = info["actionId"] as? String ?? ""
        let noticeId = info["noticeId"] as? String
        let files = (info["files"] as? [String] ?? []).map { URL(fileURLWithPath: $0) }
        let action = response.actionIdentifier
        await MainActor.run {
            if noticeId != nil {
                if action == UNNotificationDefaultActionIdentifier { openNotice?() }
                return
            }
            switch action {
            case Self.reveal, UNNotificationDefaultActionIdentifier:
                if !files.isEmpty { NSWorkspace.shared.activateFileViewerSelecting(files) }
            case Self.undo:
                undoHandler?(id)
            default:
                break
            }
        }
    }
}
#endif
