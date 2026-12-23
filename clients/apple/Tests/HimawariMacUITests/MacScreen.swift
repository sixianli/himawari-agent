#if os(macOS)
import AppKit
import Foundation
import SwiftUI
import Testing
import Vision

private final class FrontWindow: NSWindow {
    override var canBecomeKey: Bool { true }
    override var isKeyWindow: Bool { true }
}

@MainActor
struct MacScreen {
    struct Words {
        let text: String
        let center: NSPoint
        let start: NSPoint
    }

    let window: NSWindow
    let host: NSView

    init(_ view: some View) {
        _ = NSApplication.shared
        let host = NSHostingView(rootView: view)
        host.frame = NSRect(origin: .zero, size: host.fittingSize)
        let window = FrontWindow(contentRect: host.frame, styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = host
        window.orderFrontRegardless()
        window.makeKey()
        host.layoutSubtreeIfNeeded()
        self.window = window
        self.host = host
    }

    func button(_ label: String) throws -> NSPoint? {
        if let named = button(label, under: host, depth: 0) { return named }
        return try words().first { $0.text == label }?.center
    }

    private func button(_ label: String, under element: Any, depth: Int) -> NSPoint? {
        guard depth < 100, let node = element as? any NSAccessibilityProtocol else { return nil }
        let frame = node.accessibilityFrame()
        let named = node.accessibilityLabel() == label || node.accessibilityTitle() == label
        if named, node.accessibilityRole() == .button, node.isAccessibilityEnabled(), !frame.isEmpty {
            return window.convertPoint(fromScreen: NSPoint(x: frame.midX, y: frame.midY))
        }
        for child in node.accessibilityChildren() ?? [] {
            if let found = button(label, under: child, depth: depth + 1) { return found }
        }
        return nil
    }

    private func names(under element: Any, depth: Int) -> [String] {
        guard depth < 100, let node = element as? any NSAccessibilityProtocol else { return [] }
        let own = [node.accessibilityRole()?.rawValue, node.accessibilityLabel(), node.accessibilityTitle()].compactMap { $0 }.filter { !$0.isEmpty }
        return [own.joined(separator: " ")] + (node.accessibilityChildren() ?? []).flatMap { names(under: $0, depth: depth + 1) }
    }

    func words() throws -> [Words] {
        let (picture, shown) = try picture()
        let reading = VNRecognizeTextRequest()
        reading.recognitionLevel = .accurate
        reading.recognitionLanguages = ["en-US", "zh-Hans"]
        reading.usesLanguageCorrection = false
        try VNImageRequestHandler(cgImage: picture).perform([reading])
        return (reading.results ?? []).compactMap { found in
            guard let text = found.topCandidates(1).first?.string else { return nil }
            let box = found.boundingBox
            let y = box.midY * shown.height
            return Words(text: text, center: NSPoint(x: box.midX * shown.width, y: y), start: NSPoint(x: box.minX * shown.width + box.height * shown.height, y: y))
        }
    }

    private func picture() throws -> (CGImage, NSSize) {
        host.layoutSubtreeIfNeeded()
        window.displayIfNeeded()
        if let onScreen = try photographed() { return (onScreen, window.frame.size) }
        let bitmap = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: bitmap)
        return (try #require(bitmap.cgImage), host.bounds.size)
    }

    private func photographed() throws -> CGImage? {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("mac-screen-\(UUID().uuidString).png")
        defer { try? FileManager.default.removeItem(at: file) }
        let camera = Process()
        camera.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
        camera.arguments = ["-x", "-o", "-l\(window.windowNumber)", file.path]
        try camera.run()
        camera.waitUntilExit()
        guard let data = try? Data(contentsOf: file) else { return nil }
        return NSBitmapImageRep(data: data)?.cgImage
    }

    func click(_ point: NSPoint) throws {
        func mouse(_ type: NSEvent.EventType) throws -> NSEvent {
            try #require(NSEvent.mouseEvent(
                with: type,
                location: point,
                modifierFlags: [],
                timestamp: ProcessInfo.processInfo.systemUptime,
                windowNumber: window.windowNumber,
                context: nil,
                eventNumber: 0,
                clickCount: 1,
                pressure: type == .leftMouseDown ? 1 : 0
            ))
        }
        let press = try mouse(.leftMouseDown)
        let release = try mouse(.leftMouseUp)
        NSApplication.shared.postEvent(release, atStart: false)
        window.sendEvent(press)
        if let waiting = NSApplication.shared.nextEvent(matching: .leftMouseUp, until: Date(), inMode: .default, dequeue: true) {
            window.sendEvent(waiting)
        }
    }

    func resize(to size: NSSize) {
        window.setContentSize(size)
        host.layoutSubtreeIfNeeded()
    }

    func holds(_ identifier: String) -> Bool {
        holds(identifier, under: host, depth: 0)
    }

    private func holds(_ identifier: String, under element: Any, depth: Int) -> Bool {
        guard depth < 100, let node = element as? any NSAccessibilityProtocol else { return false }
        if node.accessibilityIdentifier() == identifier { return true }
        return (node.accessibilityChildren() ?? []).contains { holds(identifier, under: $0, depth: depth + 1) }
    }

    func drop(_ files: [URL], at point: NSPoint) -> Bool {
        let drag = FilesBeingDragged(files, over: window, at: point)
        var target = host.hitTest(host.convert(point, from: nil)) ?? host
        while target.registeredDraggedTypes.isEmpty, let outer = target.superview { target = outer }
        guard !target.draggingEntered(drag).isEmpty else { return false }
        guard !target.draggingUpdated(drag).isEmpty, target.prepareForDragOperation(drag) else { return false }
        let taken = target.performDragOperation(drag)
        target.concludeDragOperation(drag)
        return taken
    }

    func wait(seconds: Double = 30, _ reached: () throws -> Bool) async throws -> Bool {
        let deadline = ContinuousClock.now + .seconds(seconds)
        while ContinuousClock.now < deadline {
            if try reached() { return true }
            try await Task.sleep(for: .milliseconds(200))
        }
        return false
    }

    func seen() -> String {
        if let shown = try? picture().0, let png = NSBitmapImageRep(cgImage: shown).representation(using: .png, properties: [:]) {
            Attachment.record(png, named: "screen.png")
        }
        let read = ((try? words()) ?? []).map { "\($0.text) (\(Int($0.center.x)), \(Int($0.center.y)))" }
        return (["read from the picture:"] + read + ["named for accessibility:"] + names(under: host, depth: 0)).joined(separator: "\n")
    }
}

@MainActor
private final class FilesBeingDragged: NSObject, @preconcurrency NSDraggingInfo {
    let draggingDestinationWindow: NSWindow?
    let draggingSourceOperationMask: NSDragOperation = .copy
    let draggingLocation: NSPoint
    let draggedImageLocation: NSPoint
    let draggedImage: NSImage? = nil
    let draggingPasteboard: NSPasteboard
    let draggingSource: Any? = nil
    let draggingSequenceNumber = Int.random(in: 1...Int(Int32.max))
    let springLoadingHighlight = NSSpringLoadingHighlight.none
    var draggingFormation = NSDraggingFormation.default
    var animatesToDestination = false
    var numberOfValidItemsForDrop: Int

    init(_ files: [URL], over window: NSWindow, at point: NSPoint) {
        draggingPasteboard = NSPasteboard(name: NSPasteboard.Name("drag-\(UUID().uuidString)"))
        draggingPasteboard.clearContents()
        draggingPasteboard.writeObjects(files.map { $0 as NSURL })
        draggingDestinationWindow = window
        draggingLocation = point
        draggedImageLocation = point
        numberOfValidItemsForDrop = files.count
    }

    func slideDraggedImage(to screenPoint: NSPoint) {}
    func resetSpringLoading() {}

    func enumerateDraggingItems(
        options: NSDraggingItemEnumerationOptions,
        for view: NSView?,
        classes: [AnyClass],
        searchOptions: [NSPasteboard.ReadingOptionKey: Any],
        using block: (NSDraggingItem, Int, UnsafeMutablePointer<ObjCBool>) -> Void
    ) {
        var stop = ObjCBool(false)
        for (index, item) in (draggingPasteboard.readObjects(forClasses: classes, options: searchOptions) ?? []).enumerated() {
            guard !stop.boolValue, let writer = item as? any NSPasteboardWriting else { return }
            block(NSDraggingItem(pasteboardWriter: writer), index, &stop)
        }
    }
}
#endif
