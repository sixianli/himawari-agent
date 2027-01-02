#if os(macOS)
import AppKit
import HimawariCore
import HimawariDesign
import HimawariFiles
import HimawariManage
import HimawariShell
import SwiftUI

@MainActor
public final class MacAppDelegate: NSObject, NSApplicationDelegate {
    let menu: MenuBarModel
    let main: MacMainModel
    let updater: MacUpdater?
    private var controller: MenuBarController?
    private var visibility: MacWindowVisibility?
    private var openWindow: OpenWindowAction?
    private var openSettingsAction: OpenSettingsAction?

    public override init() {
        let settings = MacSettingsStore()
        let desk = MacSoftwareDesk.forThisMac(settings)
        let alsoDoes = desk.map { [MacSoftwareActions(desk: $0)] } ?? []
        let findsMessages: @Sendable () -> Bool = { [messages = settings.messagesSwitch] in messages.isOn }
        let turnOnMessages: @Sendable () async -> Void = { [weak settings] in await settings?.setSeesMessages(true) }
        #if DEBUG
        let app = MacWindowDemo.output == nil ? AppModel(kind: .mac, alsoDoes: alsoDoes, macApps: desk?.keeper, findsMessages: findsMessages, turnOnMessages: turnOnMessages) : MacWindowDemo.app()
        #else
        let app = AppModel(kind: .mac, alsoDoes: alsoDoes, macApps: desk?.keeper, findsMessages: findsMessages, turnOnMessages: turnOnMessages)
        #endif
        app.onFoldersChanged = { [weak settings] in Task { await settings?.loadFolders() } }
        menu = MenuBarModel(app: app, settings: settings)
        main = MacMainModel(app: app)
        updater = MacUpdater.forMainBundle()
        super.init()
    }

    public func applicationDidFinishLaunching(_ notification: Notification) {
        AppLaunchClock.processLaunched(inForeground: true)
        #if DEBUG
        if let folder = MacDemoScene.requestedOutput {
            MacDemo.record(into: folder)
            NSApp.terminate(nil)
            return
        }
        if let folder = MacWindowDemo.output {
            Task { await MacWindowDemo.record(self, into: folder) }
            return
        }
        #endif
        let guide = MacChromeGuideWindow(chrome: menu.chrome)
        menu.chrome.showGuide = { guide.show() }
        MacChromeInstaller.live?.refreshIfInstalled()
        let controller = MenuBarController(model: menu) { [main] in try await main.mainThread() }
        controller.openMain = { [weak self] in self?.showMainWindow() }
        controller.openSettingsWindow = { [weak self] in self?.showSettings() }
        main.showSettings = { [weak self] in self?.showSettings($0) }
        controller.openAwaiting = { [weak self] in
            guard let self else { return }
            main.go(to: .her(.approvals))
            showMainWindow()
        }
        self.controller = controller
        updater?.mover?.offer(.launch)
        FileReadingTask.schedule()
        let visibility = MacWindowVisibility { [weak self] seen in self?.menu.app.windowSeen(seen) }
        visibility.start()
        self.visibility = visibility
    }

    func register(_ openWindow: OpenWindowAction, _ openSettings: OpenSettingsAction) {
        self.openWindow = openWindow
        openSettingsAction = openSettings
    }

    func showMainWindow() {
        guard main.isSignedIn else { return }
        NSApp.activate()
        openWindow?(id: MacScenes.mainWindow)
    }

    func showSettings(_ tab: MacSettingsTab? = nil) {
        if let tab { main.settingsTab = tab }
        NSApp.activate()
        openSettingsAction?()
    }

    public func applicationDidBecomeActive(_ notification: Notification) {
        menu.app.becameActive()
        Task { await main.workspace?.rereadSettings() }
        menu.settings.refreshPermissions()
    }

    public func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        false
    }

    public func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag {
            if main.isSignedIn { showMainWindow() } else { controller?.showSignIn() }
        }
        return true
    }
}
#endif
