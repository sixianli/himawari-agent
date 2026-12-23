#if os(macOS)
import AppKit
import Foundation
import HimawariCore
import HimawariDesign
import Observation

struct MacChromeInstaller {
    static let chromeBundleId = "com.google.Chrome"
    static let seenName = "chrome-extension-seen"

    let bundle: Bundle
    let support: URL
    let chromeSupport: URL

    static var live: MacChromeInstaller? {
        guard let library = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else { return nil }
        return MacChromeInstaller(
            bundle: .main,
            support: library.appendingPathComponent("himawari-mac", isDirectory: true),
            chromeSupport: library.appendingPathComponent("Google/Chrome", isDirectory: true)
        )
    }

    var bundledFolder: URL? { bundle.url(forResource: ChromeExtension.folderName, withExtension: nil) }
    var bundledPageScripts: URL? {
        bundle.url(forResource: (ChromeExtension.pageScriptsName as NSString).deletingPathExtension, withExtension: "mjs")
    }
    var installedFolder: URL { support.appendingPathComponent(ChromeExtension.folderName, isDirectory: true) }
    var hostManifest: URL {
        chromeSupport.appendingPathComponent("NativeMessagingHosts", isDirectory: true).appendingPathComponent("\(ChromeExtension.hostName).json")
    }
    var seenMarker: URL { support.appendingPathComponent(Self.seenName) }

    var bundledManifest: Data? {
        bundledFolder.flatMap { try? Data(contentsOf: $0.appendingPathComponent("manifest.json")) }
    }

    var extensionId: String? { bundledManifest.flatMap(ChromeExtension.extensionId(manifest:)) }

    @MainActor var chromeApp: URL? { NSWorkspace.shared.urlForApplication(withBundleIdentifier: Self.chromeBundleId) }

    var seen: Bool { FileManager.default.fileExists(atPath: seenMarker.path) }

    func markSeen() {
        try? FileManager.default.createDirectory(at: support, withIntermediateDirectories: true)
        try? Data(ISO8601DateFormatter().string(from: Date()).utf8).write(to: seenMarker, options: .atomic)
    }

    @discardableResult
    func install() throws -> URL {
        guard let folder = bundledFolder, let scripts = bundledPageScripts, let extensionId,
              let executable = bundle.executablePath
        else { throw CocoaError(.fileNoSuchFile) }
        let files = FileManager.default
        try files.createDirectory(at: support, withIntermediateDirectories: true)
        let staging = support.appendingPathComponent("\(ChromeExtension.folderName).new", isDirectory: true)
        try? files.removeItem(at: staging)
        try files.copyItem(at: folder, to: staging)
        try files.copyItem(at: scripts, to: staging.appendingPathComponent(ChromeExtension.pageScriptsName))
        if files.fileExists(atPath: installedFolder.path) {
            _ = try files.replaceItemAt(installedFolder, withItemAt: staging)
        } else {
            try files.moveItem(at: staging, to: installedFolder)
        }
        try files.createDirectory(at: hostManifest.deletingLastPathComponent(), withIntermediateDirectories: true)
        try ChromeExtension.hostManifest(executable: executable, extensionId: extensionId).write(to: hostManifest, options: .atomic)
        return installedFolder
    }

    func refreshIfInstalled() {
        guard FileManager.default.fileExists(atPath: installedFolder.path) else { return }
        let installed = try? Data(contentsOf: installedFolder.appendingPathComponent("manifest.json"))
        let wanted = bundle.executablePath.flatMap { executable in
            extensionId.flatMap { try? ChromeExtension.hostManifest(executable: executable, extensionId: $0) }
        }
        let current = try? Data(contentsOf: hostManifest)
        guard installed.flatMap(ChromeExtension.version(manifest:)) != bundledManifest.flatMap(ChromeExtension.version(manifest:)) || current != wanted else { return }
        try? install()
    }

    @MainActor func openExtensionsPage() {
        guard let chromeApp, let page = URL(string: "chrome://extensions") else { return }
        NSWorkspace.shared.open([page], withApplicationAt: chromeApp, configuration: NSWorkspace.OpenConfiguration())
    }
}

public enum MacChromeNativeHost {
    static let answerTimeout: TimeInterval = 20

    public static func runIfCalled() {
        guard ChromeExtension.calledByAnExtension(CommandLine.arguments) else { return }
        exit(run())
    }

    static func run() -> Int32 {
        guard let installer = MacChromeInstaller.live, let extensionId = installer.extensionId,
              ChromeExtension.calledBy(arguments: CommandLine.arguments, extensionId: extensionId),
              readRequest() != nil
        else { return 1 }
        guard let credentials = SharedVault(bundle: .main).activeCredentials() else { return 1 }
        let http = DeviceHTTPClient()
        http.use(credentials)
        let api = DeviceAPI(http: http)
        let box = TicketBox()
        let done = DispatchSemaphore(value: 0)
        Task.detached {
            box.ticket = try? await api.chromeSocketTicket()
            done.signal()
        }
        guard done.wait(timeout: .now() + answerTimeout) == .success, let ticket = box.ticket,
              let answer = try? ChromeExtension.answer(origin: credentials.origin, token: ticket.token)
        else { return 1 }
        FileHandle.standardOutput.write(ChromeExtension.framed(answer))
        installer.markSeen()
        return 0
    }

    private static func readRequest() -> Data? {
        var buffer = Data()
        while buffer.count <= ChromeExtension.messageLimit + 4 {
            if let message = ChromeExtension.unframed(buffer) { return message }
            let chunk = FileHandle.standardInput.availableData
            if chunk.isEmpty { return nil }
            buffer.append(chunk)
        }
        return nil
    }

    private final class TicketBox: @unchecked Sendable {
        var ticket: ChromeSocketTicket?
    }
}

enum MacChromeState: Equatable {
    case noChrome
    case notInstalled
    case connected
    case chromeClosed
}

@MainActor
@Observable
final class MacChromeModel {
    static let pollSeconds: UInt64 = 3

    private(set) var state: MacChromeState
    private(set) var installFailed = false
    @ObservationIgnored var showGuide: () -> Void = {}
    @ObservationIgnored private let api: DeviceAPI?
    @ObservationIgnored private let installer: MacChromeInstaller?
    @ObservationIgnored private let demoFolder: URL?

    init(api: DeviceAPI, installer: MacChromeInstaller? = .live) {
        self.api = api
        self.installer = installer
        demoFolder = nil
        state = installer?.chromeApp == nil ? .noChrome : (installer?.seen == true ? .chromeClosed : .notInstalled)
    }

    init(demo state: MacChromeState) {
        api = nil
        installer = nil
        demoFolder = Bundle.main.bundleURL
        self.state = state
    }

    func watch() async {
        guard api != nil else { return }
        while !Task.isCancelled {
            await refresh()
            try? await Task.sleep(nanoseconds: Self.pollSeconds * 1_000_000_000)
        }
    }

    func refresh() async {
        guard let api, let installer else { return }
        let status = try? await api.chromeExtensionStatus()
        if status?.connected == true {
            state = .connected
        } else if installer.chromeApp == nil {
            state = .noChrome
        } else {
            state = installer.seen ? .chromeClosed : .notInstalled
        }
    }

    var extensionFolder: URL? { installer?.installedFolder ?? demoFolder }

    func startInstall() {
        guard let installer else { return }
        do {
            try installer.install()
            installFailed = false
        } catch {
            installFailed = true
            return
        }
        installer.openExtensionsPage()
        showGuide()
    }

    func revealExtension() {
        guard let extensionFolder else { return }
        NSWorkspace.shared.activateFileViewerSelecting([extensionFolder])
    }
}
#endif
