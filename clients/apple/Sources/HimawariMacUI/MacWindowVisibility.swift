#if os(macOS)
import AppKit

@MainActor
final class MacWindowVisibility: NSObject {
    private let isSeen: @MainActor () -> Bool
    private let changed: @MainActor (Bool) -> Void
    private var seen = false

    init(
        isSeen: @escaping @MainActor () -> Bool = { MacWindowVisibility.anyWindowIsSeen() },
        changed: @escaping @MainActor (Bool) -> Void
    ) {
        self.isSeen = isSeen
        self.changed = changed
        super.init()
    }

    func start() {
        let workspace = NSWorkspace.shared.notificationCenter
        NotificationCenter.default.addObserver(self, selector: #selector(update), name: NSWindow.didChangeOcclusionStateNotification, object: nil)
        workspace.addObserver(self, selector: #selector(update), name: NSWorkspace.willSleepNotification, object: nil)
        workspace.addObserver(self, selector: #selector(update), name: NSWorkspace.didWakeNotification, object: nil)
        workspace.addObserver(self, selector: #selector(update), name: NSWorkspace.screensDidSleepNotification, object: nil)
        workspace.addObserver(self, selector: #selector(update), name: NSWorkspace.screensDidWakeNotification, object: nil)
        update()
    }

    @objc func update() {
        let now = isSeen()
        guard now != seen else { return }
        seen = now
        changed(now)
    }

    static func anyWindowIsSeen() -> Bool {
        guard CGDisplayIsAsleep(CGMainDisplayID()) == 0 else { return false }
        return NSApplication.shared.windows.contains { showsContent($0) && $0.isVisible && $0.occlusionState.contains(.visible) }
    }

    static func showsContent(_ window: NSWindow) -> Bool {
        window.canBecomeKey
    }
}
#endif
