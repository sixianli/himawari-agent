#if os(macOS)
import HimawariDesign
import HimawariManage
import HimawariShell
import ServiceManagement
import SwiftUI

struct MacSettingsWindow: View {
    let menu: MenuBarModel
    let main: MacMainModel
    let updater: MacUpdater?

    var body: some View {
        TabView {
            Tab(L.text("settings.tab.general"), systemImage: "gearshape") {
                MacGeneralSettings(updater: updater, passkeys: main.passkeys)
            }
            if let workspace = main.workspace {
                ForEach(main.settingsSections, id: \.self) { section in
                    Tab(section.title, systemImage: MacSettingsWindow.symbol(section)) {
                        HerSectionPane(model: main.app, section: section, workspace: workspace, talk: { main.talk($0) }, openChat: {})
                            .frame(minHeight: DesignTokens.Mac.settingsHeight)
                    }
                }
            }
            Tab(L.text("settings.tab.mac"), systemImage: "laptopcomputer") {
                MacSettingsView(store: menu.settings, chrome: menu.chrome, shortcutState: menu.shortcutState)
            }
        }
        .frame(width: DesignTokens.Mac.settingsWindowWidth)
    }

    static func symbol(_ section: HerSection) -> String {
        switch section {
        case .about: "info.circle"
        case .developer: "hammer"
        default: "gearshape"
        }
    }
}

struct MacGeneralSettings: View {
    let updater: MacUpdater?
    var passkeys: PasskeyStore?
    @State private var launchAtLogin = SMAppService.mainApp.status == .enabled
    @State private var failed = false

    var body: some View {
        Form {
            Section {
                Toggle(L.text("settings.launchAtLogin"), isOn: Binding(get: { launchAtLogin }, set: { setLaunchAtLogin($0) }))
                if SMAppService.mainApp.status == .requiresApproval {
                    Text(L.text("settings.launchAtLogin.needsApproval"))
                        .foregroundStyle(.secondary)
                    Button(L.text("settings.launchAtLogin.openLoginItems")) {
                        SMAppService.openSystemSettingsLoginItems()
                    }
                }
            } footer: {
                Text(L.text("settings.launchAtLogin.detail"))
                    .foregroundStyle(.secondary)
            }
            if let passkeys {
                PasskeySection(store: passkeys)
            }
            if let updater {
                Section {
                    Toggle(L.text("settings.autoUpdate"), isOn: Binding(get: { updater.checksAutomatically }, set: { updater.setChecksAutomatically($0) }))
                    Button(L.text("menu.checkForUpdates")) { updater.checkForUpdates() }
                        .disabled(!updater.canCheck)
                } footer: {
                    Text(L.text("settings.autoUpdate.detail"))
                        .foregroundStyle(.secondary)
                }
            }
        }
        .formStyle(.grouped)
        .onAppear { launchAtLogin = SMAppService.mainApp.status == .enabled }
        .task { await passkeys?.load() }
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
            failed = true
        }
        launchAtLogin = SMAppService.mainApp.status == .enabled
    }
}
#endif
