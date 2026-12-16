#if os(macOS)
import AppKit
import SwiftUI

@MainActor
final class MacAppMover {
    enum Reason {
        case launch
        case update
    }

    private let placement: MacAppPlacement
    private var progress: NSPanel?

    init(placement: MacAppPlacement) {
        self.placement = placement
    }

    static func forMainBundle() -> MacAppMover? {
        MacAppPlacement.forMainBundle().map(MacAppMover.init)
    }

    func offer(_ reason: Reason) {
        let alert = NSAlert()
        alert.messageText = L.text(reason == .launch ? "move.title" : "move.title.update")
        alert.informativeText = L.format("move.detail", placement.sourceFolderName)
        alert.addButton(withTitle: L.text("move.confirm"))
        alert.addButton(withTitle: L.text("move.later"))
        NSApp.activate()
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        Task { await move() }
    }

    private func move() async {
        showProgress()
        let placement = placement
        let result = await Task.detached(priority: .userInitiated) { () -> Error? in
            do {
                try placement.move()
                return nil
            } catch {
                return error
            }
        }.value
        progress?.close()
        progress = nil
        if let result {
            let alert = NSAlert(error: result)
            alert.messageText = L.text("move.failed")
            alert.informativeText = L.format("move.failed.detail", placement.destination.deletingLastPathComponent().path(percentEncoded: false))
            alert.runModal()
            return
        }
        relaunch(placement.destination)
    }

    private func showProgress() {
        let panel = NSPanel(contentRect: .zero, styleMask: [.titled], backing: .buffered, defer: false)
        panel.title = L.text("app.name")
        panel.contentViewController = NSHostingController(rootView: ProgressView(L.text("move.moving")).padding(24))
        panel.center()
        panel.makeKeyAndOrderFront(nil)
        progress = panel
    }

    private func relaunch(_ app: URL) {
        let waiter = Process()
        waiter.executableURL = URL(filePath: "/bin/sh")
        waiter.arguments = ["-c", "while /bin/kill -0 \"$1\" 2>/dev/null; do /bin/sleep 0.2; done; /usr/bin/open \"$2\"", "sh", String(ProcessInfo.processInfo.processIdentifier), app.path(percentEncoded: false)]
        do {
            try waiter.run()
        } catch {
            NSWorkspace.shared.open(app)
        }
        NSApp.terminate(nil)
    }
}
#endif
