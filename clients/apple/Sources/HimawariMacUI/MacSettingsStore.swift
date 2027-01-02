#if os(macOS)
import AppKit
import ApplicationServices
import Foundation
import HimawariActions
import HimawariCore
import HimawariFiles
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

struct MacFolder: Sendable, Equatable, Identifiable {
    let id: String
    let name: String
    let path: String?
    let canChange: Bool
}

private struct FoldersKeptInSettings: Decodable {
    struct Folder: Decodable {
        let path: String
        let access: String
        let bookmark: Data?

        var url: URL {
            var stale = false
            let marked = bookmark.flatMap { try? URL(resolvingBookmarkData: $0, options: .withoutUI, bookmarkDataIsStale: &stale) }
            return marked ?? URL(fileURLWithPath: path)
        }
    }

    let folders: [Folder]
}

@MainActor
@Observable
final class MacSettingsStore {
    private(set) var settings: MacAccessSettings
    private(set) var folders: [MacFolder] = []
    private(set) var foldersLoaded = false
    private(set) var foldersFailed = false
    private(set) var accessibilityAllowed: Bool
    private(set) var standings: [String: MacAppStanding] = [:]
    private(set) var uncontrolled: Set<String> = []
    @ObservationIgnored let messagesSwitch: MessagesSwitch
    @ObservationIgnored var sourcesChanged: (() -> Void)?
    @ObservationIgnored private let file: URL?
    @ObservationIgnored private let keeper: (any FolderKeeping)?
    @ObservationIgnored private var isDemo = false
    @ObservationIgnored var onShortcutChange: ((KeyShortcut) -> Void)?

    init(file: URL? = MacSettingsStore.defaultFile, keeper: (any FolderKeeping)? = DeviceFiles.shared.map(FolderKeeper.init)) {
        self.file = file
        self.keeper = keeper
        let kept = file.flatMap { try? Data(contentsOf: $0) }
        let saved = kept.flatMap { try? JSONDecoder().decode(MacAccessSettings.self, from: $0) } ?? MacAccessSettings()
        settings = saved
        let chosenBefore = kept.flatMap { try? JSONDecoder().decode(FoldersKeptInSettings.self, from: $0) }?.folders ?? []
        messagesSwitch = MessagesSwitch(saved.seesMessages)
        accessibilityAllowed = AXIsProcessTrusted()
        refreshApps()
        Task {
            if chosenBefore.isEmpty { await loadFolders() } else { await bringOver(chosenBefore) }
        }
    }

    init(demo: MacAccessSettings, folders: [MacFolder] = [], uncontrolled: Set<String> = [], messagesReadable: Bool = true, messagesProblem: MessagesProblem? = nil) {
        file = nil
        keeper = nil
        isDemo = true
        settings = demo
        self.folders = folders
        foldersLoaded = true
        messagesSwitch = MessagesSwitch(demo.seesMessages)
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

    private func save() {
        guard let file else { return }
        try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? JSONEncoder().encode(settings).write(to: file, options: .atomic)
    }

    var sources: MacSources? {
        guard foldersLoaded else { return nil }
        return MacSources(
            messages: settings.seesMessages ? (messagesReadable ? .on : .notAllowed) : .off,
            folders: folders.map { MacSources.Folder(name: $0.name, canChange: $0.canChange) }
        )
    }

    func loadFolders() async {
        guard let keeper, let chosen = try? await keeper.chosen(), let found = try? await DeviceFiles.aside({ chosen.on ? chosen.folders.map(Self.found) : [] }) else { return }
        folders = found
        foldersLoaded = true
        sourcesChanged?()
    }

    private nonisolated static func found(_ folder: ChosenFolder) -> MacFolder {
        let opened = try? FolderDoor.chosen.open(folder.bookmark)
        defer { opened?.close() }
        let path = opened.map(\.root.path).flatMap { FileManager.default.fileExists(atPath: $0) ? $0 : nil }
        return MacFolder(id: folder.id, name: folder.name, path: path, canChange: folder.canChange)
    }

    private func bringOver(_ before: [FoldersKeptInSettings.Folder]) async {
        await keepFolders { keeper in
            for folder in before where FileManager.default.fileExists(atPath: folder.url.path) {
                let known = Set(try await keeper.chosen().folders.map(\.id))
                try await Self.choose(folder.url, with: keeper)
                guard folder.access == "readWrite", let added = try await keeper.chosen().folders.first(where: { !known.contains($0.id) }) else { continue }
                try await keeper.setCanChange(true, of: added.id)
            }
        }
        if !foldersFailed { save() }
    }

    func addFolders(_ urls: [URL]) async {
        await keepFolders { keeper in
            for url in urls { try await Self.choose(url, with: keeper) }
        }
    }

    private nonisolated static func choose(_ folder: URL, with keeper: any FolderKeeping) async throws {
        let shown = FileManager.default.displayName(atPath: folder.path)
        try await keeper.choose(folder) { place in
            if case let .named(name) = place { name } else { shown }
        }
    }

    func setCanChange(_ canChange: Bool, of folderId: String) async {
        await keepFolders { try await $0.setCanChange(canChange, of: folderId) }
    }

    func removeFolder(_ folderId: String) async {
        await keepFolders { try await $0.drop(folderId) }
    }

    private func keepFolders(_ change: (any FolderKeeping) async throws -> Void) async {
        guard let keeper else { return }
        do {
            try await change(keeper)
            foldersFailed = false
        } catch {
            foldersFailed = true
        }
        await loadFolders()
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
        messagesSwitch.turn(on: on)
        if !on { messagesProblem = nil }
        save()
        sourcesChanged?()
        if on, !isDemo { Task { await ContactsPermission().request() } }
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
        refreshApps()
        let readable = MessagesFile.isReadable()
        guard readable != messagesReadable else { return }
        messagesReadable = readable
        sourcesChanged?()
    }

    private(set) var messagesReadable: Bool = MessagesFile.isReadable()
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
