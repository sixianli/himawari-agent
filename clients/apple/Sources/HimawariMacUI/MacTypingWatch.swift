#if os(macOS)
import AppKit
import CoreGraphics

@MainActor
final class MacTypingWatch {
    static let simulatedKeyCode: CGKeyCode = 0
    static let pauseBetweenKeys = Duration.milliseconds(60)
    static let keysInARow = 60
    static let pauseBetweenSentences = Duration.seconds(20)

    private(set) var arrived = 0
    private(set) var repeats = 0
    private(set) var sent = 0
    private(set) var losses: [MacSoftwareTrialReport.FocusLoss] = []
    private(set) var pointerMovedAlone = false
    private(set) var windowChanges: [String] = []
    var during = "" {
        didSet { mark(during) }
    }
    var lost: [MacSoftwareTrialReport.LostKey] { sentKeys.filter { !arrivedNumbers.contains($0.number) } }

    private var keysBefore: UInt32 = 0
    private var mouseBefore: UInt32 = 0
    private var pointerBefore = NSPoint.zero
    private var monitor: Any?
    private var activation: NSObjectProtocol?
    private var sentKeys: [MacSoftwareTrialReport.LostKey] = []
    private var arrivedNumbers: Set<Int> = []
    private var windowObservers: [NSObjectProtocol] = []
    private let clock = ContinuousClock()
    private let created = ContinuousClock().now
    private var typist: Task<Void, Never>?

    var pressed: Int { Int(Self.keys() &- keysBefore) }

    func begin(simulating: Bool) {
        keysBefore = Self.keys()
        mouseBefore = Self.mouse()
        pointerBefore = NSEvent.mouseLocation
        monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            self?.arrived += 1
            if let number = event.cgEvent?.getIntegerValueField(.eventSourceUserData), number > 0 { self?.arrivedNumbers.insert(Int(number)) }
            if event.isARepeat { self?.repeats += 1 }
            return event
        }
        windowObservers = [NSWindow.didResignKeyNotification, NSWindow.didBecomeKeyNotification, NSApplication.didResignActiveNotification, NSApplication.didBecomeActiveNotification].map { name in
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.mark(name.rawValue) }
            }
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
                    try? await Task.sleep(for: self.sent.isMultiple(of: Self.keysInARow) ? Self.pauseBetweenSentences : Self.pauseBetweenKeys)
                }
            }
        }
    }

    func mark(_ what: String) { windowChanges.append("\(sinceStart) \(what)") }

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
        for observer in windowObservers { NotificationCenter.default.removeObserver(observer) }
        monitor = nil
        activation = nil
    }

    private func typeOne() {
        let source = CGEventSource(stateID: .combinedSessionState)
        guard let down = CGEvent(keyboardEventSource: source, virtualKey: Self.simulatedKeyCode, keyDown: true),
              let up = CGEvent(keyboardEventSource: source, virtualKey: Self.simulatedKeyCode, keyDown: false)
        else { return }
        sent += 1
        down.setIntegerValueField(.eventSourceUserData, value: Int64(sent))
        sentKeys.append(.init(number: sent, during: during, milliseconds: sinceStart))
        down.post(tap: .cghidEventTap)
        up.post(tap: .cghidEventTap)
    }

    private var sinceStart: Int { Int((clock.now - created) / .milliseconds(1)) }

    private static func keys() -> UInt32 { CGEventSource.counterForEventType(.hidSystemState, eventType: .keyDown) }

    private static func mouse() -> UInt32 {
        [CGEventType.mouseMoved, .leftMouseDragged, .rightMouseDragged].reduce(0) { $0 &+ CGEventSource.counterForEventType(.hidSystemState, eventType: $1) }
    }
}
#endif
