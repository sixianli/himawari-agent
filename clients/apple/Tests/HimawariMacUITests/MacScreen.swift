#if os(macOS)
import AppKit
import Foundation
import HimawariDesign
@testable import HimawariMacUI
import SwiftUI
import Testing

private struct ClickWatch {
    private static let patience = DispatchTimeInterval.seconds(20)
    private static let framesShown = 160
    private let wait: DispatchWorkItem

    init(_ place: String) {
        wait = DispatchWorkItem { Self.giveUp(place) }
        DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + Self.patience, execute: wait)
    }

    func returned() { wait.cancel() }

    private static func giveUp(_ place: String) {
        let stack = FileManager.default.temporaryDirectory.appendingPathComponent("click-\(UUID().uuidString).txt")
        let look = Process()
        look.executableURL = URL(fileURLWithPath: "/usr/bin/sample")
        look.arguments = ["\(ProcessInfo.processInfo.processIdentifier)", "1", "-file", stack.path]
        look.standardOutput = FileHandle.nullDevice
        look.standardError = FileHandle.nullDevice
        try? look.run()
        look.waitUntilExit()
        let main = ((try? String(contentsOf: stack, encoding: .utf8)) ?? "")
            .components(separatedBy: "Thread_").first { $0.contains("com.apple.main-thread") } ?? "no stack"
        let frames = main.split(separator: "\n").map { $0.drop { " +!:|".contains($0) } }.suffix(framesShown)
        let told = (["error: UNIT_TEST_CLICK_STUCK the click at \(place) never returned"] + frames.map { "UNIT_TEST_DETAIL \($0)" }).joined(separator: "\n")
        FileHandle.standardError.write(Data((told + "\n").utf8))
        _exit(EXIT_FAILURE)
    }
}

@MainActor
enum OpenedMenus {
    private(set) static var closed = 0
    private static let watch = NotificationCenter.default.addObserver(forName: NSMenu.didBeginTrackingNotification, object: nil, queue: nil) { opened in
        (opened.object as? NSObject)?.perform(#selector(NSMenu.cancelTracking), with: nil, afterDelay: 0, inModes: [.eventTracking])
        MainActor.assumeIsolated { closed += 1 }
    }

    static func closeFromNowOn() { _ = watch }
}

@MainActor
struct MacScreen {
    static let composerTop: CGFloat = 66
    static let clickEvery: CGFloat = 9
    static let redderThanOthers = 80
    static let greenLikeBlue = 50
    static let detailWords = DesignTokens.Mac.detailPaddingTop + DesignTokens.TypeScale.macDetailTitle.size * 1.5 + DesignTokens.Mac.detailTitleGap + DesignTokens.TypeScale.body.size * 1.5

    let window: NSWindow
    let host: NSView

    init(_ view: some View) {
        AppKitException.tellBeforeCrashing()
        OpenedMenus.closeFromNowOn()
        _ = NSApplication.shared.setActivationPolicy(.accessory)
        let host = NSHostingView(rootView: view)
        host.frame = NSRect(origin: .zero, size: host.fittingSize)
        let window = MacDemoWindow(contentRect: host.frame, styleMask: [.titled])
        window.contentView = host
        window.orderFrontRegardless()
        window.makeKey()
        host.layoutSubtreeIfNeeded()
        self.window = window
        self.host = host
    }

    func close() {
        closeSheets()
        window.close()
    }

    func closeSheets() {
        for sheet in window.sheets { window.endSheet(sheet) }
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
        let hit = host.hitTest(host.superview?.convert(point, from: nil) ?? point).map { String(describing: type(of: $0)) } ?? "nothing"
        let watch = ClickWatch("(\(Int(point.x)), \(Int(point.y))) of \(host.bounds.size) on \(hit)")
        defer { watch.returned() }
        NSApplication.shared.postEvent(release, atStart: false)
        window.sendEvent(press)
        _ = NSApplication.shared.nextEvent(matching: .leftMouseUp, until: Date(), inMode: .default, dequeue: true)
        window.sendEvent(release)
    }

    func redInk() throws -> Int {
        let picture = try #require(contentOnScreen() ?? cached()?.cgImage)
        let bytesPerPixel = 4
        let colours = try #require(CGColorSpace(name: CGColorSpace.sRGB))
        let canvas = try #require(CGContext(
            data: nil,
            width: picture.width,
            height: picture.height,
            bitsPerComponent: 8,
            bytesPerRow: picture.width * bytesPerPixel,
            space: colours,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ))
        canvas.draw(picture, in: CGRect(x: 0, y: 0, width: picture.width, height: picture.height))
        let bytes = try #require(canvas.data).assumingMemoryBound(to: UInt8.self)
        return (0..<(picture.width * picture.height)).count { pixel in
            let red = Int(bytes[pixel * bytesPerPixel])
            let green = Int(bytes[pixel * bytesPerPixel + 1])
            let blue = Int(bytes[pixel * bytesPerPixel + 2])
            return red - max(green, blue) > Self.redderThanOthers && abs(green - blue) < Self.greenLikeBlue
        }
    }

    private func contentOnScreen() -> CGImage? {
        guard let whole = photographed()?.cgImage else { return nil }
        let content = (CGFloat(whole.height) * host.bounds.height / window.frame.height).rounded(.down)
        return whole.cropping(to: CGRect(x: 0, y: CGFloat(whole.height) - content, width: CGFloat(whole.width), height: content))
    }

    func clickUpwards(at columns: [CGFloat], keepingSheets: Bool, leavingTop: CGFloat = 0, until reached: () -> Bool) async throws -> Bool {
        for column in columns {
            for y in stride(from: Self.composerTop, to: host.bounds.height - leavingTop, by: Self.clickEvery) {
                if reached() { return true }
                if Task.isCancelled { return false }
                if !keepingSheets { closeSheets() }
                try click(NSPoint(x: column, y: y))
                try? await Task.sleep(for: .milliseconds(20))
            }
        }
        return reached()
    }

    func keepClicking(at columns: [CGFloat], keepingSheets: Bool, leavingTop: CGFloat = 0, until reached: () -> Bool) async throws -> Bool {
        while !Task.isCancelled {
            if try await clickUpwards(at: columns, keepingSheets: keepingSheets, leavingTop: leavingTop, until: reached) { return true }
            try? await Task.sleep(for: .milliseconds(200))
        }
        return false
    }

    static func chatColumns(_ parts: [CGFloat], from start: CGFloat, width: CGFloat) -> [CGFloat] {
        let column = min(DesignTokens.Mac.chatColumnMaxWidth, width - 2 * DesignTokens.Mac.chatPaddingX)
        return parts.map { start + (width - column) / 2 + $0 * column }
    }

    static func chatColumns(_ parts: [CGFloat]) -> [CGFloat] {
        chatColumns(parts, from: DesignTokens.Mac.sidebarWidth, width: DesignTokens.Mac.windowWidth - DesignTokens.Mac.sidebarWidth)
    }

    func drop(_ files: [URL], at point: NSPoint) -> Bool {
        let drag = FilesBeingDragged(files, over: window, at: point)
        for target in dropTargets(under: point, in: host) {
            guard !target.draggingEntered(drag).isEmpty else { continue }
            guard !target.draggingUpdated(drag).isEmpty, target.prepareForDragOperation(drag) else { return false }
            let taken = target.performDragOperation(drag)
            target.concludeDragOperation(drag)
            return taken
        }
        return false
    }

    private func dropTargets(under point: NSPoint, in view: NSView) -> [NSView] {
        guard !view.isHidden, view.bounds.contains(view.convert(point, from: nil)) else { return [] }
        let inside = view.subviews.reversed().flatMap { dropTargets(under: point, in: $0) }
        return view.registeredDraggedTypes.isEmpty ? inside : inside + [view]
    }

    func wait(_ reached: () throws -> Bool) async throws -> Bool {
        while !Task.isCancelled {
            if try reached() { return true }
            try? await Task.sleep(for: .milliseconds(200))
        }
        return false
    }

    func describe() {
        print("UNIT_TEST_DETAIL window size=\(host.bounds.size) visible=\(window.isVisible) key=\(window.isKeyWindow) seen=\(window.occlusionState.contains(.visible)) sheets=\(window.sheets.count)")
        describe(host, depth: 0)
        for y in stride(from: Self.composerTop, to: host.bounds.height, by: 60) {
            let hit = host.hitTest(NSPoint(x: host.bounds.width * 0.33, y: y)).map { String(describing: type(of: $0)) } ?? "nothing"
            print("UNIT_TEST_DETAIL hit y=\(Int(y)) \(hit)")
        }
        for name in names(under: host, depth: 0).prefix(60) { print("UNIT_TEST_DETAIL named \(name)") }
        print("UNIT_TEST_DETAIL picture screen \(small(photographed()))")
        print("UNIT_TEST_DETAIL picture cached \(small(cached()))")
    }

    private func photographed() -> NSBitmapImageRep? {
        let picture = FileManager.default.temporaryDirectory.appendingPathComponent("mac-screen-\(UUID().uuidString).png")
        defer { try? FileManager.default.removeItem(at: picture) }
        let camera = Process()
        camera.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
        camera.arguments = ["-x", "-o", "-l\(window.windowNumber)", picture.path]
        do { try camera.run() } catch { return nil }
        camera.waitUntilExit()
        return (try? Data(contentsOf: picture)).flatMap { NSBitmapImageRep(data: $0) }
    }

    private func cached() -> NSBitmapImageRep? {
        guard let bitmap = host.bitmapImageRepForCachingDisplay(in: host.bounds) else { return nil }
        host.cacheDisplay(in: host.bounds, to: bitmap)
        return bitmap
    }

    private func small(_ bitmap: NSBitmapImageRep?) -> String {
        bitmap?.representation(using: .jpeg, properties: [.compressionFactor: 0.3])?.base64EncodedString() ?? "none"
    }

    private func describe(_ view: NSView, depth: Int) {
        guard depth < 40 else { return }
        let frame = view.frame
        print("UNIT_TEST_DETAIL view \(String(repeating: "  ", count: depth))\(String(describing: type(of: view)).prefix(60)) \(Int(frame.minX)),\(Int(frame.minY)) \(Int(frame.width))x\(Int(frame.height))\(view.isHidden ? " hidden" : "")\(view.registeredDraggedTypes.isEmpty ? "" : " takes drops")\((view as? NSClipView).map { " from \(Int($0.bounds.minY))" } ?? "")")
        for child in view.subviews { describe(child, depth: depth + 1) }
    }

    private func names(under element: Any, depth: Int) -> [String] {
        guard depth < 60, let node = element as? any NSAccessibilityProtocol else { return [] }
        let own = [node.accessibilityRole()?.rawValue, node.accessibilityLabel(), node.accessibilityTitle()].compactMap { $0 }.filter { !$0.isEmpty }
        return [own.joined(separator: " ")] + (node.accessibilityChildren() ?? []).flatMap { names(under: $0, depth: depth + 1) }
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
