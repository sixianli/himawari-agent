#if os(macOS)
import AppKit
import CoreGraphics

@MainActor
final class MacTypingWatch {
    static let simulatedKeyCode: CGKeyCode = 0
    static let pauseBetweenKeys = Duration.milliseconds(60)

    private(set) var arrived = 0
    private(set) var repeats = 0
    private(set) var sent = 0
    private(set) var losses: [MacSoftwareTrialReport.FocusLoss] = []
    private(set) var pointerMovedAlone = false
    var during = ""

    private var keysBefore: UInt32 = 0
    private var mouseBefore: UInt32 = 0
    private var pointerBefore = NSPoint.zero
    private var monitor: Any?
    private var activation: NSObjectProtocol?
    private var typist: Task<Void, Never>?

    var pressed: Int { Int(Self.keys() &- keysBefore) }

    func begin(simulating: Bool) {
        keysBefore = Self.keys()
        mouseBefore = Self.mouse()
        pointerBefore = NSEvent.mouseLocation
        monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            self?.arrived += 1
            if event.isARepeat { self?.repeats += 1 }
            return event
        }
        activation = NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { [weak self] note in
            let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
            guard let app, app.processIdentifier != ProcessInfo.processInfo.processIdentifier else { return }
            let name = app.bundleIdentifier ?? ""
            MainActor.assumeIsolated {
                guard let self else { return }
                self.losses.append(.init(during: self.during, wentTo: name))
            }
        }
        if simulating {
            typist = Task { [weak self] in
                while !Task.isCancelled {
                    guard let self else { return }
                    self.typeOne()
                    try? await Task.sleep(for: Self.pauseBetweenKeys)
                }
            }
        }
    }

    func notePointer() {
        let mouse = Self.mouse()
        let pointer = NSEvent.mouseLocation
        if mouse == mouseBefore, pointer != pointerBefore { pointerMovedAlone = true }
        mouseBefore = mouse
        pointerBefore = pointer
    }

    func end() async {
        typist?.cancel()
        try? await Task.sleep(for: .seconds(1))
        if let monitor { NSEvent.removeMonitor(monitor) }
        if let activation { NSWorkspace.shared.notificationCenter.removeObserver(activation) }
        monitor = nil
        activation = nil
    }

    private func typeOne() {
        let source = CGEventSource(stateID: .combinedSessionState)
        guard let down = CGEvent(keyboardEventSource: source, virtualKey: Self.simulatedKeyCode, keyDown: true),
              let up = CGEvent(keyboardEventSource: source, virtualKey: Self.simulatedKeyCode, keyDown: false)
        else { return }
        down.post(tap: .cghidEventTap)
        up.post(tap: .cghidEventTap)
        sent += 1
    }

    private static func keys() -> UInt32 { CGEventSource.counterForEventType(.hidSystemState, eventType: .keyDown) }

    private static func mouse() -> UInt32 {
        [CGEventType.mouseMoved, .leftMouseDragged, .rightMouseDragged].reduce(0) { $0 &+ CGEventSource.counterForEventType(.hidSystemState, eventType: $1) }
    }
}
#endif
