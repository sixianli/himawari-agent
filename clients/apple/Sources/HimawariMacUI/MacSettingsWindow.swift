#if os(macOS)
import AppKit
import HimawariDesign
import HimawariManage
import HimawariShell
import ServiceManagement
import SwiftUI

enum MacSettingsTab: Hashable {
    case general
    case her(HerSettingsTab)
    case thisMac

    static let all: [MacSettingsTab] =
        [.general] + HerSettingsTab.allCases.filter { $0 != .about }.map(MacSettingsTab.her) + [.thisMac, .her(.about)]

    var id: String {
        switch self {
        case .general: "general"
        case .her(let tab): tab.rawValue
        case .thisMac: "this-mac"
        }
    }

    var title: String {
        switch self {
        case .general: L.text("settings.tab.general")
        case .her(let tab): tab.title
        case .thisMac: L.text("settings.tab.mac")
        }
    }

    var icon: IconName {
        switch self {
        case .general: .settings
        case .her(let tab): tab.icon
        case .thisMac: .deviceLaptop
        }
    }
}

struct MacSettingsWindow: View {
    let menu: MenuBarModel
    @Bindable var main: MacMainModel
    let updater: MacUpdater?

    var body: some View {
        TabView(selection: $main.settingsTab) {
            ForEach(tabs, id: \.self) { tab in
                Tab(value: tab) {
                    page(tab)
                        .frame(width: DesignTokens.Mac.settingsWidth, height: DesignTokens.Mac.settingsHeight)
                        .navigationTitle(tab.title)
                } label: {
                    Label {
                        Text(tab.title)
                    } icon: {
                        Icon.forTab(tab.icon)
                    }
                }
            }
        }
        .toolbarBackgroundVisibility(.visible, for: .windowToolbar)
        .environment(\.serviceLogos, main.app.serviceLogos)
    }

    private var tabs: [MacSettingsTab] {
        MacSettingsTab.all.filter { tab in
            if case .her = tab { return main.workspace != nil }
            return true
        }
    }

    @ViewBuilder
    private func page(_ tab: MacSettingsTab) -> some View {
        switch tab {
        case .general:
            MacGeneralSettings(store: menu.settings, shortcutState: menu.shortcutState, updater: updater)
        case .her(let tab):
            if let workspace = main.workspace {
                HerSettingsPane(tab: tab, workspace: workspace, doors: main.doors)
            }
        case .thisMac:
            MacAccessSettingsPage(store: menu.settings, chrome: menu.chrome)
        }
    }
}

struct MacGeneralSettings: View {
    let store: MacSettingsStore
    let shortcutState: GlobalShortcut.State?
    let updater: MacUpdater?
    @State private var loginItem = SMAppService.mainApp.status
    @State private var failed = false

    var body: some View {
        GroupedPage {
            Section {
                Toggle(isOn: Binding(get: { loginItem == .enabled }, set: { setLaunchAtLogin($0) })) {
                    Text(L.text("settings.launchAtLogin"))
                    Text(L.text(loginItem == .requiresApproval ? "settings.launchAtLogin.needsApproval" : "settings.launchAtLogin.detail"))
                        .foregroundStyle(Color.hmMuted)
                }
                if loginItem == .requiresApproval {
                    Button(L.text("settings.launchAtLogin.openLoginItems")) { SMAppService.openSystemSettingsLoginItems() }
                }
                ShortcutRow(store: store, state: shortcutState)
            }
            if let updater {
                Section {
                    Toggle(isOn: Binding(get: { updater.checksAutomatically }, set: { updater.setChecksAutomatically($0) })) {
                        Text(L.text("settings.autoUpdate"))
                        Text(L.text("settings.autoUpdate.detail")).foregroundStyle(Color.hmMuted)
                    }
                    Button(L.text("menu.checkForUpdates")) { updater.checkForUpdates() }
                        .disabled(!updater.canCheck)
                } header: {
                    Text(L.text("settings.updates")).foregroundStyle(Color.hmMuted)
                }
            }
        }
        .onAppear { loginItem = SMAppService.mainApp.status }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in loginItem = SMAppService.mainApp.status }
        .alert(L.text("settings.launchAtLogin.failed"), isPresented: $failed) {}
    }

    private func setLaunchAtLogin(_ on: Bool) {
        do {
            if on {
                try SMAppService.mainApp.register()
            } else {
                try SMAppService.mainApp.unregister()
            }
        } catch {
            failed = SMAppService.mainApp.status != .requiresApproval
        }
        loginItem = SMAppService.mainApp.status
    }
}

struct ShortcutRow: View {
    let store: MacSettingsStore
    let state: GlobalShortcut.State?
    @State private var recording = false
    @State private var needsModifier = false
    @State private var monitor: Any?

    var body: some View {
        LabeledContent {
            Button(recording ? L.text("settings.shortcut.record") : GlobalShortcut.label(store.settings.shortcut)) {
                recording ? stop() : start()
            }
            .accessibilityIdentifier("settings.shortcut")
        } label: {
            Text(L.text("settings.shortcut"))
            if let problem {
                Text(problem).foregroundStyle(Color.hmDanger)
            }
        }
        .onDisappear(perform: stop)
    }

    private var problem: String? {
        if needsModifier { return L.text("settings.shortcut.needsModifier") }
        if case .taken = state { return L.text("settings.shortcut.taken") }
        return nil
    }

    private func start() {
        recording = true
        needsModifier = false
        monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
            guard !GlobalShortcut.cancels(event) else {
                stop()
                return nil
            }
            guard let shortcut = GlobalShortcut.shortcut(from: event) else { return event }
            guard shortcut.hasModifier else {
                needsModifier = true
                return nil
            }
            needsModifier = false
            store.setShortcut(shortcut)
            stop()
            return nil
        }
    }

    private func stop() {
        recording = false
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
    }
}
#endif
