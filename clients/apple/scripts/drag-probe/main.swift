import AppKit
import SwiftUI

let arguments = CommandLine.arguments

func say(_ text: String) {
    FileHandle.standardOutput.write(Data((text + "\n").utf8))
}

final class Chip: NSView, NSDraggingSource {
    let url: URL
    init(url: URL, frame: NSRect) {
        self.url = url
        super.init(frame: frame)
        wantsLayer = true
        layer?.backgroundColor = NSColor.systemGreen.cgColor
    }
    required init?(coder: NSCoder) { nil }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) { say("APPKIT_MOUSE_DOWN") }
    override func mouseDragged(with event: NSEvent) {
        let item = NSDraggingItem(pasteboardWriter: url as NSURL)
        item.setDraggingFrame(bounds, contents: NSWorkspace.shared.icon(forFile: url.path))
        beginDraggingSession(with: [item], event: event, source: self)
    }
    func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation { [.copy, .link, .generic] }
    func draggingSession(_ session: NSDraggingSession, willBeginAt screenPoint: NSPoint) { say("APPKIT_DRAG_BEGAN") }
    func draggingSession(_ session: NSDraggingSession, endedAt screenPoint: NSPoint, operation: NSDragOperation) { say("APPKIT_DRAG_ENDED operation=\(operation.rawValue)") }
}

struct SwiftUIChip: View {
    let url: URL
    var body: some View {
        Color.orange.onDrag {
            say("SWIFTUI_DRAG_BEGAN")
            return NSItemProvider(object: url as NSURL)
        }
    }
}

final class FirstMouseHosting: NSHostingView<SwiftUIChip> {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

@MainActor
func show(first: URL, second: URL) {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 260, height: 260), styleMask: [.titled, .nonactivatingPanel, .fullSizeContentView], backing: .buffered, defer: false)
    panel.level = .floating
    panel.hidesOnDeactivate = false
    let screen = NSScreen.screens[0].frame
    panel.setFrameTopLeftPoint(NSPoint(x: screen.width - 270, y: screen.height - 120))
    let content = NSView(frame: NSRect(x: 0, y: 0, width: 260, height: 260))
    let appKit = Chip(url: first, frame: NSRect(x: 30, y: 130, width: 200, height: 60))
    let swiftUI = FirstMouseHosting(rootView: SwiftUIChip(url: second))
    swiftUI.frame = NSRect(x: 30, y: 30, width: 200, height: 60)
    content.addSubview(appKit)
    content.addSubview(swiftUI)
    panel.contentView = content
    panel.orderFrontRegardless()
    for (name, view) in [("appkit", appKit as NSView), ("swiftui", swiftUI as NSView)] {
        let spot = panel.convertToScreen(view.convert(view.bounds, to: nil))
        say("CHIP \(name) \(Int(spot.midX)) \(Int(screen.height - spot.midY))")
    }
    say("SCREEN \(Int(screen.width)) \(Int(screen.height))")
    app.run()
}

func drag(from start: CGPoint, to end: CGPoint) {
    say("POST_ACCESS \(CGPreflightPostEventAccess())")
    let source = CGEventSource(stateID: .hidSystemState)
    func post(_ type: CGEventType, _ point: CGPoint, wait: UInt32) {
        CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: point, mouseButton: .left)?.post(tap: .cghidEventTap)
        usleep(wait)
    }
    post(.mouseMoved, start, wait: 300_000)
    post(.leftMouseDown, start, wait: 300_000)
    let steps = 60
    for step in 1...steps {
        let part = CGFloat(step) / CGFloat(steps)
        post(.leftMouseDragged, CGPoint(x: start.x + (end.x - start.x) * part, y: start.y + (end.y - start.y) * part), wait: 20_000)
    }
    for step in 0..<20 {
        post(.leftMouseDragged, CGPoint(x: end.x + CGFloat(step % 2), y: end.y), wait: 50_000)
    }
    post(.leftMouseUp, end, wait: 500_000)
}

switch arguments[1] {
case "show": MainActor.assumeIsolated { show(first: URL(fileURLWithPath: arguments[2], isDirectory: true), second: URL(fileURLWithPath: arguments[3], isDirectory: true)) }
case "drag":
    let numbers = arguments[2...5].compactMap(Double.init)
    drag(from: CGPoint(x: numbers[0], y: numbers[1]), to: CGPoint(x: numbers[2], y: numbers[3]))
default: exit(2)
}
