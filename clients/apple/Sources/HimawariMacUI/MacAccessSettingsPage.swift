#if os(macOS)
import AppKit
import HimawariCore
import HimawariDesign
import SwiftUI
import UniformTypeIdentifiers

struct MacAccessSettingsPage: View {
    let store: MacSettingsStore
    let chrome: MacChromeModel

    var body: some View {
        GroupedPage {
            Section {
                ChromeRow(chrome: chrome)
            } header: {
                header("settings.chrome")
            }
            Section {
                SeesFrontmostRow(store: store)
                SeesMessagesRow(store: store)
            } header: {
                header("settings.sees")
            } footer: {
                if store.settings.seesMessages {
                    Text(L.text("settings.sees.messages.note")).foregroundStyle(Color.hmMuted)
                }
            }
            Section {
                ForEach(store.folders) { FolderRow(store: store, folder: $0) }
                AddRow(title: L.text("settings.folder.add"), add: addFolders)
            } header: {
                header("settings.folders")
            } footer: {
                Text(L.text(store.foldersFailed ? "settings.folders.failed" : "settings.folders.note"))
                    .foregroundStyle(store.foldersFailed ? Color.hmDanger : Color.hmMuted)
            }
            Section {
                ForEach(store.settings.apps) { app in
                    LabeledContent(app.name) {
                        Text(L.text(AppsPermissionRow.words(store.standing(of: app))))
                        RemoveButton(name: app.name) { store.removeApp(app.bundleId) }
                    }
                }
                AddRow(title: L.text("settings.apps.add"), add: addApps)
            } header: {
                header("settings.apps")
            }
            if !store.usableApps.isEmpty {
                Section {
                    AppsPermissionRow(store: store)
                } header: {
                    header("settings.system")
                }
            }
        }
        .onAppear { store.refreshPermissions() }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in store.refreshPermissions() }
        .task { await chrome.watch() }
        .task { await store.loadFolders() }
    }

    private func header(_ key: String) -> some View {
        Text(L.text(key)).foregroundStyle(Color.hmMuted)
    }

    private func addFolders() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = true
        guard panel.runModal() == .OK else { return }
        Task { await store.addFolders(panel.urls) }
    }

    private func addApps() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = true
        panel.allowedContentTypes = [.applicationBundle]
        panel.directoryURL = FileManager.default.urls(for: .applicationDirectory, in: .localDomainMask).first
        let onlyAllowable = OnlyAllowableApps()
        panel.delegate = onlyAllowable
        defer { panel.delegate = nil }
        guard panel.runModal() == .OK else { return }
        store.addApps(panel.urls)
    }
}

@MainActor
private final class OnlyAllowableApps: NSObject, NSOpenSavePanelDelegate {
    func panel(_ sender: Any, shouldEnable url: URL) -> Bool {
        url.pathExtension != "app" || MacSettingsStore.mayBeAllowed(url)
    }
}

struct AppsPermissionRow: View {
    let store: MacSettingsStore

    private var waiting: [AppGrant] { store.usableApps.filter { store.uncontrolled.contains($0.bundleId) } }

    var body: some View {
        LabeledContent {
            Text(L.text(waiting.isEmpty ? "settings.system.given" : "settings.system.notGiven"))
            if let first = waiting.first {
                Button(L.text("settings.system.open")) { store.askToControl(first) }
                    .accessibilityIdentifier("settings.system.open")
            }
        } label: {
            Text(L.text("settings.system.control"))
            if !waiting.isEmpty {
                Text(L.format("settings.system.waiting", waiting.map(\.name).formatted(.list(type: .and))))
                    .foregroundStyle(Color.hmDanger)
            }
        }
    }

    static func words(_ standing: MacAppStanding) -> String {
        switch standing {
        case .always: "settings.apps.always"
        case .onlyReads: "settings.apps.onlyReads"
        case .never: "settings.apps.never"
        case .missing: "settings.apps.missing"
        }
    }
}

private struct AddRow: View {
    let title: String
    let add: () -> Void

    var body: some View {
        Button(action: add) {
            Label {
                Text(title)
            } icon: {
                Icon(.plus, size: DesignTokens.Mac.settingsIcon)
            }
        }
        .rowButton()
    }
}

private struct RemoveButton: View {
    let name: String
    let remove: () -> Void

    var body: some View {
        Button(action: remove) {
            Icon(.x, size: DesignTokens.IconSize.chevron)
        }
        .buttonStyle(.bordered)
        .buttonBorderShape(.circle)
        .controlSize(.small)
        .help(L.text("settings.remove"))
        .accessibilityLabel(L.format("settings.remove.named", name))
    }
}

private struct FolderRow: View {
    let store: MacSettingsStore
    let folder: MacFolder

    var body: some View {
        LabeledContent {
            Picker(folder.name, selection: Binding(get: { folder.canChange }, set: { canChange in Task { await store.setCanChange(canChange, of: folder.id) } })) {
                Text(L.text("settings.folder.read")).tag(false)
                Text(L.text("settings.folder.readWrite")).tag(true)
            }
            .labelsHidden()
            .fixedSize()
            RemoveButton(name: folder.name) { Task { await store.removeFolder(folder.id) } }
        } label: {
            Text(folder.name)
            Text(folder.path.map { ($0 as NSString).abbreviatingWithTildeInPath } ?? L.text("settings.folder.missing"))
                .foregroundStyle(folder.path == nil ? Color.hmDanger : Color.hmMuted)
                .lineLimit(1)
                .truncationMode(.middle)
        }
    }
}

private struct ChromeRow: View {
    let chrome: MacChromeModel

    var body: some View {
        HStack(spacing: DesignTokens.Size.rowGap) {
            InstalledAppIcon(bundleId: MacChromeInstaller.chromeBundleId, fallback: .world, size: DesignTokens.Mac.settingsIcon)
                .foregroundStyle(Color.hmText)
            VStack(alignment: .leading, spacing: DesignTokens.Size.textGap) {
                Text(L.text("settings.chrome.extension"))
                Text(L.text("settings.chrome.why"))
                    .hmType(DesignTokens.TypeScale.secondary)
                    .foregroundStyle(Color.hmMuted)
                if chrome.installFailed {
                    Text(L.text("settings.chrome.failed"))
                        .hmType(DesignTokens.TypeScale.secondary)
                        .foregroundStyle(Color.hmDanger)
                }
            }
            Spacer(minLength: DesignTokens.Size.rowGap)
            if chrome.state == .notInstalled {
                Button(L.text("settings.chrome.install")) { chrome.startInstall() }
                    .prominentButton()
                    .accessibilityIdentifier("settings.chrome.install")
            } else {
                Text(L.text(Self.line(chrome.state)))
                    .foregroundStyle(Color.hmMuted)
                    .multilineTextAlignment(.trailing)
            }
        }
    }

    static func line(_ state: MacChromeState) -> String {
        switch state {
        case .noChrome: "settings.chrome.noChrome"
        case .notInstalled: "settings.chrome.notInstalled"
        case .connected: "settings.chrome.connected"
        case .chromeClosed: "settings.chrome.closed"
        }
    }
}

private struct SeesFrontmostRow: View {
    let store: MacSettingsStore

    private var needsAccess: Bool { store.settings.seesFrontmost && !store.accessibilityAllowed }

    var body: some View {
        Toggle(isOn: Binding(get: { store.settings.seesFrontmost }, set: { store.setSeesFrontmost($0) })) {
            Text(L.text("settings.sees.frontmost"))
            if needsAccess {
                Text(L.text("settings.sees.needsAccessibility")).foregroundStyle(Color.hmDanger)
            }
        }
        if needsAccess {
            Button(L.text("settings.sees.openAccessibility")) { MacSettingsStore.openPrivacyPane("Privacy_Accessibility") }
        }
    }
}

struct SeesMessagesRow: View {
    static let revealScheme = "himawari-reveal"
    let store: MacSettingsStore

    private var needsAccess: Bool { store.settings.seesMessages && !store.messagesReadable }

    var body: some View {
        Toggle(isOn: Binding(get: { store.settings.seesMessages }, set: { store.setSeesMessages($0) })) {
            Text(L.text("settings.sees.messages"))
            if needsAccess {
                Text(L.text("settings.sees.needsFullDisk")).foregroundStyle(Color.hmDanger)
            } else if store.settings.seesMessages, let problem = store.messagesProblem {
                Text(Self.text(for: problem)).foregroundStyle(Color.hmDanger)
            } else {
                Text(L.text(store.settings.seesMessages ? "settings.sees.messages.on" : "settings.sees.messages.kinds")).foregroundStyle(Color.hmMuted)
            }
        }
        if needsAccess {
            VStack(alignment: .leading, spacing: DesignTokens.Mac.detailTitleGap) {
                Text(L.text("settings.sees.fullDisk.step1"))
                Text(Self.linked(L.text("settings.sees.fullDisk.step2")))
                    .environment(\.openURL, OpenURLAction { url in
                        guard url.scheme == Self.revealScheme else { return .systemAction }
                        MacSettingsStore.revealApp()
                        return .handled
                    })
                Text(L.text("settings.sees.fullDisk.step3"))
            }
            .hmType(DesignTokens.TypeScale.secondary)
            .foregroundStyle(Color.hmMuted)
            Button(L.text("settings.sees.openFullDisk")) { MacSettingsStore.openPrivacyPane("Privacy_AllFiles") }
        }
    }

    static func linked(_ text: String) -> AttributedString {
        (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(text)
    }

    static func text(for problem: MessagesProblem) -> String {
        switch problem {
        case .serverNotReady: L.text("settings.sees.messages.serverNotReady")
        case .cannotRead: L.text("settings.sees.messages.cannotRead")
        case let .unknownLayout(missing): L.format("settings.sees.messages.unknownLayout", missing.joined(separator: ", "))
        case .cannotSend: L.text("settings.sees.messages.cannotSend")
        }
    }
}
#endif
