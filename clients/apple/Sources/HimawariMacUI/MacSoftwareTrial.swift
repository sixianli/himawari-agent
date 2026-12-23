#if os(macOS)
import AppKit
import HimawariCore
import SwiftUI

public enum MacSoftwareTrial {
    static let argument = "-HimawariMacTrial"
    static let typingArgument = "-HimawariMacTrialTypes"

    static var requestedFolder: URL? {
        let arguments = CommandLine.arguments
        guard let index = arguments.firstIndex(of: argument), arguments.indices.contains(index + 1) else { return nil }
        return URL(fileURLWithPath: arguments[index + 1], isDirectory: true)
    }

    @MainActor public static func runIfCalled() {
        guard let folder = requestedFolder else { return }
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        let trial = MacSoftwareTrialController(folder: folder, typesByItself: CommandLine.arguments.contains(typingArgument))
        app.delegate = trial
        withExtendedLifetime(trial) { app.run() }
        exit(0)
    }
}

@MainActor
final class MacSoftwareTrialController: NSObject, NSApplicationDelegate {
    private let trial: MacSoftwareTrialRun
    private let typesByItself: Bool
    private var window: NSWindow?

    init(folder: URL, typesByItself: Bool) {
        trial = MacSoftwareTrialRun(folder: folder)
        self.typesByItself = typesByItself
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let window = NSWindow(contentViewController: NSHostingController(rootView: MacSoftwareTrialView(trial: trial)))
        window.title = L.text("trial.title")
        window.isReleasedWhenClosed = false
        window.center()
        window.makeKeyAndOrderFront(nil)
        self.window = window
        NSApp.activate()
        guard typesByItself else { return }
        Task {
            await trial.run(simulatingTyping: true)
            NSApp.terminate(nil)
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}
#endif
