#if os(macOS)
import AppKit
import ApplicationServices
import Foundation
import HimawariCore
import Observation

enum MacAppStanding: Equatable {
    case always
    case onlyReads
    case never
    case missing
}

enum MessagesProblem: Equatable {
    case serverNotReady
    case cannotRead
    case unknownLayout([String])
    case cannotSend
}

@MainActor
@Observable
final class MacSettingsStore {
    private(set) var settings: MacAccessSettings
    private(set) var accessibilityAllowed: Bool
    private(set) var standings: [String: MacAppStanding] = [:]
    private(set) var uncontrolled: Set<String> = []
    @ObservationIgnored private let file: URL?
    @ObservationIgnored private var isDemo = false
    @ObservationIgnored var onShortcutChange: ((KeyShortcut) -> Void)?

    init(file: URL? = MacSettingsStore.defaultFile) {
        self.file = file
        let saved = file.flatMap { try? Data(contentsOf: $0) }.flatMap { try? JSONDecoder().decode(MacAccessSettings.self, from: $0) }
        settings = saved ?? MacAccessSettings()
        accessibilityAllowed = AXIsProcessTrusted()
        settings.folders = settings.folders.map(Self.refreshed)
        refreshApps()
    }

    init(demo: MacAccessSettings, uncontrolled: Set<String> = [], messagesReadable: Bool = true, messagesProblem: MessagesProblem? = nil) {
        file = nil
        isDemo = true
        settings = demo
        accessibilityAllowed = true
        standings = Dictionary(uniqueKeysWithValues: demo.apps.map { ($0.bundleId, .always) })
        self.uncontrolled = uncontrolled
        self.messagesReadable = messagesReadable
        self.messagesProblem = messagesProblem
    }

    static var defaultFile: URL? {
        try? FileManager.default
            .url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appendingPathComponent("himawari-mac", isDirectory: true)
            .appendingPathComponent("settings.json")
    }

    private static func refreshed(_ grant: FolderGrant) -> FolderGrant {
        guard let bookmark = grant.bookmark else { return grant }
        var stale = false
        guard let url = try? URL(resolvingBookmarkData: bookmark, options: [.withoutUI], bookmarkDataIsStale: &stale) else { return grant }
        guard url.path != grant.path || stale else { return grant }
        return FolderGrant(id: grant.id, path: url.path, access: grant.access, bookmark: (try? url.bookmarkData()) ?? bookmark)
    }

    private func save() {
        guard let file else { return }
        try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? JSONEncoder().encode(settings).write(to: file, options: .atomic)
    }

    func folderExists(_ grant: FolderGrant) -> Bool {
        var directory: ObjCBool = false
        return FileManager.default.fileExists(atPath: grant.path, isDirectory: &directory) && directory.boolValue
    }

    func addFolders(_ urls: [URL]) {
        for url in urls {
            settings.add(FolderGrant(path: url.path, access: .read, bookmark: try? url.bookmarkData()))
        }
        save()
    }

    func setAccess(_ access: FolderAccess, for grantId: String) {
        guard let index = settings.folders.firstIndex(where: { $0.id == grantId }) else { return }
        settings.folders[index].access = access
        save()
    }

    func removeFolder(_ grantId: String) {
        settings.folders.removeAll { $0.id == grantId }
        save()
    }

    func addApps(_ urls: [URL]) {
        for url in urls {
            guard Self.mayBeAllowed(url), let bundleId = Bundle(url: url)?.bundleIdentifier else { continue }
            let name = FileManager.default.displayName(atPath: url.path).replacingOccurrences(of: ".app", with: "")
            settings.add(AppGrant(bundleId: bundleId, name: name))
        }
        save()
        refreshApps()
    }

    static func mayBeAllowed(_ app: URL) -> Bool {
        guard let registration = MacAppRegistration(app: app) else { return false }
        return MacSoftwareGate(himawari: Bundle.main.bundleIdentifier).neverUses(registration) == nil
    }

    private static func standing(of bundleId: String) -> MacAppStanding {
        guard let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId), let registration = MacAppRegistration(app: app) else { return .missing }
        guard mayBeAllowed(app) else { return .never }
        return registration.kind == .terminal ? .onlyReads : .always
    }

    func standing(of app: AppGrant) -> MacAppStanding { standings[app.bundleId] ?? .missing }

    var usableApps: [AppGrant] {
        settings.apps.filter { [.always, .onlyReads].contains(standing(of: $0)) }
    }

    private func refreshApps() {
        guard !isDemo else { return }
        standings = Dictionary(settings.apps.map { ($0.bundleId, Self.standing(of: $0.bundleId)) }) { first, _ in first }
        uncontrolled = Set(usableApps.map(\.bundleId).filter { !MacControlGrant.allows($0) })
    }

    func askToControl(_ app: AppGrant) {
        guard !MacControlGrant.allows(app.bundleId, asking: true) else { return refreshApps() }
        Self.openPrivacyPane("Privacy_Accessibility")
    }

    func removeApp(_ bundleId: String) {
        settings.apps.removeAll { $0.bundleId == bundleId }
        save()
        refreshApps()
    }

    func setSeesFrontmost(_ on: Bool) {
        settings.seesFrontmost = on
        if on { askForAccessibility() }
        save()
    }

    @ObservationIgnored private(set) var messagesEpoch = 0

    func setSeesMessages(_ on: Bool) {
        messagesEpoch += 1
        settings.setSeesMessages(on)
        if !on { messagesProblem = nil }
        save()
    }

    @discardableResult
    func moveMessagesCursor(from expected: Int64?, to row: Int64, epoch: Int) -> Bool {
        guard epoch == messagesEpoch, settings.moveMessagesCursor(from: expected, to: row) else { return false }
        save()
        return true
    }

    func setShortcut(_ shortcut: KeyShortcut) {
        settings.shortcut = shortcut
        save()
        onShortcutChange?(shortcut)
    }

    func refreshPermissions() {
        guard !isDemo else { return }
        accessibilityAllowed = AXIsProcessTrusted()
        messagesReadable = MessagesDatabase.readable()
        refreshApps()
    }

    private(set) var messagesReadable: Bool = MessagesDatabase.readable()
    private(set) var messagesProblem: MessagesProblem? = nil

    func reportMessages(_ problem: MessagesProblem?) {
        guard messagesProblem != problem else { return }
        messagesProblem = problem
    }

    func askForAccessibility() {
        let options = ["AXTrustedCheckOptionPrompt": true] as CFDictionary
        accessibilityAllowed = AXIsProcessTrustedWithOptions(options)
    }

    static func revealApp() {
        NSWorkspace.shared.activateFileViewerSelecting([Bundle.main.bundleURL])
    }

    static func openPrivacyPane(_ anchor: String) {
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?\(anchor)") {
            NSWorkspace.shared.open(url)
        }
    }
}
#endif
