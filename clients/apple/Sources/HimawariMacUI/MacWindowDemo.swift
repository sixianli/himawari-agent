#if os(macOS) && DEBUG
import AppKit
import HimawariChat
import HimawariCore
import HimawariDesign
import HimawariManage
import HimawariShell
import SwiftUI

@MainActor
enum MacWindowDemo {
    static let argument = "-HimawariMacWindows"

    static var output: URL? {
        let arguments = ProcessInfo.processInfo.arguments
        guard let index = arguments.firstIndex(of: argument), arguments.indices.contains(index + 1) else { return nil }
        return URL(fileURLWithPath: arguments[index + 1], isDirectory: true)
    }

    private static var wideSize: NSSize {
        let room = NSScreen.main?.visibleFrame.size ?? .zero
        return NSSize(width: room.width * 2 / 3, height: room.height * 4 / 5)
    }

    static func app() -> AppModel {
        let app = AppModel.demo(.active, host: "himawari.example.com", kind: .mac)
        show(DemoChatFixtures.answered(), in: app)
        return app
    }

    static func show(_ state: DemoChatState, in app: AppModel) {
        let store = try? FileLocalStore(directory: FileManager.default.temporaryDirectory.appendingPathComponent("himawari-mac-demo", isDirectory: true))
        try? store?.write(MainThreadLookup.rememberedName, Data(DemoChatFixtures.osakaThreadId.utf8))
        app.useDemoMain(chat: .demo(state), store: store)
    }

    static func record(_ delegate: MacAppDelegate, into folder: URL) async {
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let main = delegate.main
        let workspace = HerWorkspace(demo: main.app.api, confirmKey: main.app.confirmKey)
        main.useDemo(workspace)
        await workspace.load()
        NSApp.activate()
        try? await Task.sleep(for: .seconds(2))
        let chats: [(String, DemoChatState)] = [
            ("answered", DemoChatFixtures.answered()),
            ("format", DemoChatFixtures.formatted()),
            ("rich", DemoChatFixtures.rich()),
            ("attachments", DemoChatFixtures.attachments(photos: 2)),
            ("answering", DemoChatFixtures.answering()),
            ("options", DemoChatFixtures.withOptions()),
            ("empty", DemoChatFixtures.empty()),
        ]
        for (name, look) in [("light", NSAppearance.Name.aqua), ("dark", .darkAqua)] {
            NSApp.appearance = NSAppearance(named: look)
            for (index, size) in [NSSize(width: DesignTokens.Mac.windowMinWidth, height: DesignTokens.Mac.windowMinHeight), wideSize].enumerated() {
                let width = index == 0 ? "default" : "wide"
                for (title, state) in chats where index == 1 || title == "answered" {
                    main.selection = .her(.approvals)
                    try? await Task.sleep(for: .milliseconds(300))
                    show(state, in: main.app)
                    main.selection = .chat
                    await capture(folder, "chat-\(title)-\(width)-\(name)", size: size)
                }
                for destination in main.destinations {
                    guard case .her(let section) = destination else { continue }
                    main.selection = destination
                    await capture(folder, "\(section.rawValue)-\(width)-\(name)", size: size)
                }
            }
            delegate.showSettings()
            await capture(folder, "settings-\(name)", size: nil)
            NSApp.keyWindow?.close()
        }
        NSApp.terminate(nil)
    }

    private static func capture(_ folder: URL, _ name: String, size: NSSize?) async {
        if let size, let window = NSApp.windows.first(where: { $0.isVisible && $0.identifier?.rawValue.contains(MacScenes.mainWindow) == true }) ?? NSApp.mainWindow {
            window.setFrame(NSRect(origin: NSPoint(x: 60, y: 60), size: size), display: true)
            window.makeKeyAndOrderFront(nil)
        }
        try? await Task.sleep(for: .seconds(1.5))
        guard let window = NSApp.keyWindow ?? NSApp.mainWindow ?? NSApp.windows.first(where: \.isVisible) else { return }
        let shot = Process()
        shot.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
        shot.arguments = ["-x", "-o", "-l\(window.windowNumber)", folder.appendingPathComponent(name + ".png").path]
        try? shot.run()
        shot.waitUntilExit()
        if let view = window.contentView?.superview ?? window.contentView, let bitmap = view.bitmapImageRepForCachingDisplay(in: view.bounds) {
            view.cacheDisplay(in: view.bounds, to: bitmap)
            try? bitmap.representation(using: .png, properties: [:])?.write(to: folder.appendingPathComponent("cache-" + name + ".png"))
        }
    }
}
#endif
