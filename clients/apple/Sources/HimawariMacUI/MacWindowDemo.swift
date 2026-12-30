#if os(macOS) && DEBUG
import AppKit
import HimawariChat
import HimawariCore
import HimawariDesign
import HimawariManage
import HimawariShell
import SwiftUI

enum MacWindowShot {
    enum Chat: String, CaseIterable {
        case steps
        case file
        case background
        case answering
        case approval
        case attachments
        case formatted
        case realLength = "real-length"
        case table
        case tableReadingBack = "table-reading-back"
        case tableNarrow = "table-narrow"
        case project
        case empty
        case narrow
        case narrowSteps = "narrow-steps"
    }

    enum Asking: String, CaseIterable {
        case payment
        case handOver = "hand-over"
        case chrome
        case phone
    }

    enum Project: String, CaseIterable {
        case talk
        case line
    }

    enum Deletion: String, CaseIterable {
        case picking
        case confirm
        case days
        case trash
    }

    case page(MacDestination)
    case asking(Asking)
    case installing
    case projectChanges
    case projectPlan
    case phoneCall
    case project(Project)
    case deletion(Deletion)
    case chat(Chat)
    case settings(MacSettingsTab)

    static let all: [MacWindowShot] =
        ([.chat] + HerSection.allCases.map(MacDestination.her)).map(MacWindowShot.page)
        + Asking.allCases.map(MacWindowShot.asking) + [.installing, .projectChanges, .projectPlan, .phoneCall]
        + Project.allCases.map(MacWindowShot.project)
        + Deletion.allCases.map(MacWindowShot.deletion)
        + Chat.allCases.map(MacWindowShot.chat)
        + MacSettingsTab.all.map(MacWindowShot.settings)

    var name: String {
        switch self {
        case .page(let destination): "main-\(destination.id)"
        case .asking(let shot): "asking-\(shot.rawValue)"
        case .installing: "skills-installing"
        case .projectChanges: "project-changes"
        case .projectPlan: "project-plan"
        case .phoneCall: "phone-call"
        case .project(let shot): "project-\(shot.rawValue)"
        case .deletion(let shot): "deletion-\(shot.rawValue)"
        case .chat(let shot): "chat-\(shot.rawValue)"
        case .settings(let tab): "settings-\(tab.id)"
        }
    }
}

@MainActor
enum MacWindowDemo {
    static let argument = "-HimawariMacWindows"
    static let list = "expected.txt"
    private static let looks: [(name: String, appearance: NSAppearance.Name)] = [("light", .aqua), ("dark", .darkAqua)]
    private static let films: [(name: String, mood: AvatarMood, framesPerSecond: Double)] = [("flower-frames-idle-20.png", .idle, 20), ("flower-frames-idle-30.png", .idle, 30), ("flower-frames-thinking-20.png", .thinking, 20)]
    private static let usual = NSSize(width: DesignTokens.Mac.windowWidth, height: DesignTokens.Mac.windowHeight)
    private static let readBackBy: CGFloat = 200
    private static let narrow = NSSize(width: DesignTokens.Mac.windowMinWidth, height: DesignTokens.Mac.windowMinHeight)

    static var output: URL? {
        let arguments = ProcessInfo.processInfo.arguments
        guard let index = arguments.firstIndex(of: argument), arguments.indices.contains(index + 1) else { return nil }
        return URL(fileURLWithPath: arguments[index + 1], isDirectory: true)
    }

    static func app() -> AppModel {
        let app = AppModel.demo(.active, host: "himawari.example.com", kind: .mac)
        show(DemoChatFixtures.answered(), in: app)
        return app
    }

    private static func show(_ state: DemoChatState, in app: AppModel, actions: DeviceActionsModel = .demo(empty: true)) {
        app.useDemoChat(.demo(state), actions: actions)
    }

    static func remember(_ threadId: String, in app: AppModel) {
        let store = try? FileLocalStore(directory: FileManager.default.temporaryDirectory.appendingPathComponent("himawari-mac-demo", isDirectory: true))
        try? store?.write(MainThreadLookup.rememberedName, Data(threadId.utf8))
        app.useDemoDeviceStore(store)
    }

    static func record(_ delegate: MacAppDelegate, into folder: URL) async {
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let expected = looks.flatMap { look in MacWindowShot.all.map { "\($0.name)-\(look.name).png" } } + films.map(\.name)
        try? Data(expected.joined(separator: "\n").utf8).write(to: folder.appendingPathComponent(list))
        let main = delegate.main
        remember(DemoChatFixtures.osakaThreadId, in: main.app)
        let usualWorkspace = HerWorkspace.macDemo()
        let installing = HerWorkspace.macDemo(installing: true)
        main.useDemo(usualWorkspace)
        await usualWorkspace.load()
        await installing.load()
        for film in films {
            guard let strip = AvatarFilm.strip(film.mood, framesPerSecond: film.framesPerSecond) else { continue }
            try? NSBitmapImageRep(cgImage: strip).representation(using: .png, properties: [:])?.write(to: folder.appendingPathComponent(film.name))
        }
        NSApp.activate(ignoringOtherApps: true)
        try? await Task.sleep(for: .seconds(2))
        if ProcessInfo.processInfo.environment["HIMAWARI_MAC_TITLE_BAR"] != nil {
            await tryTitleBar(with: delegate, into: folder)
            NSApp.terminate(nil)
            return
        }
        for look in looks {
            NSApp.appearance = NSAppearance(named: look.appearance)
            for shot in MacWindowShot.all {
                if case .installing = shot { main.useDemo(installing) } else { main.useDemo(usualWorkspace) }
                guard let window = await prepare(shot, with: delegate) else { continue }
                guard await staysOpen(shot, in: main) else { continue }
                await capture(window, as: folder.appendingPathComponent("\(shot.name)-\(look.name).png"))
                switch shot {
                case .projectChanges, .projectPlan, .phoneCall, .deletion: window.close()
                default: break
                }
            }
            settingsWindow?.close()
        }
        NSApp.terminate(nil)
    }

    private enum Move {
        case usual, narrow, steps, closeSteps, otherPage, chat, dark, light, nudge
    }

    private static func tryTitleBar(with delegate: MacAppDelegate, into folder: URL) async {
        let main = delegate.main
        let routes: [(String, [Move])] = [
            ("a-first-narrow", [.usual, .chat, .narrow]),
            ("b-second-narrow", [.usual, .narrow]),
            ("c-dark-narrow", [.usual, .dark, .narrow]),
            ("d-steps-closed-then-narrow", [.light, .usual, .steps, .closeSteps, .narrow]),
            ("e-steps-open-then-narrow", [.usual, .steps, .narrow, .closeSteps]),
            ("f-after-e", [.usual, .narrow]),
            ("g-steps-in-narrow", [.narrow, .steps, .closeSteps]),
            ("h-after-g", [.usual, .narrow]),
            ("i-page-and-back", [.otherPage, .chat]),
            ("j-nudged", [.nudge]),
            ("k-usual-again", [.usual]),
            ("l-other-page-in-between", [.otherPage, .narrow, .chat]),
        ]
        show(state(of: .table), in: main.app)
        var told: [String] = []
        for (name, moves) in routes {
            for (index, move) in moves.enumerated() {
                switch move {
                case .usual: _ = place(usual)
                case .narrow: _ = place(narrow)
                case .steps: openSide(.steps, in: main)
                case .closeSteps: main.side.close()
                case .otherPage: main.selection = .her(.memory)
                case .chat: main.selection = .chat
                case .dark: NSApp.appearance = NSAppearance(named: .darkAqua)
                case .light: NSApp.appearance = NSAppearance(named: .aqua)
                case .nudge:
                    if let frame = mainWindow?.frame { mainWindow?.setFrame(frame.insetBy(dx: 0, dy: -8), display: true) }
                }
                await settle()
                await settle()
                guard let window = mainWindow else { continue }
                let step = "\(name)-\(index)-\(move)"
                told.append("== \(step) window \(window.frame.size) sidebar \(main.showsSidebar) side \(main.side.isOpen)")
                if let top = window.contentView?.superview { told += layout(top, in: window, depth: 0) }
                await capture(window, as: folder.appendingPathComponent("\(step).png"))
            }
        }
        try? Data(told.joined(separator: "\n").utf8).write(to: folder.appendingPathComponent("layout.txt"))
        try? Data().write(to: folder.appendingPathComponent(list))
    }

    private static func layout(_ view: NSView, in window: NSWindow, depth: Int) -> [String] {
        guard !view.isHidden, depth < 40 else { return [] }
        let place = view.convert(view.bounds, to: nil)
        let top = window.frame.height - place.maxY
        let kind = String(describing: type(of: view))
        let safe = view.safeAreaInsets
        let scroll = (view as? NSScrollView).map { " insets \($0.contentInsets.top) auto \($0.automaticallyAdjustsContentInsets) clip \($0.contentView.bounds.minY)" } ?? ""
        let near = top < 160 && place.width > 60 && place.height > 0
        let own = near ? ["\(String(repeating: " ", count: depth))\(kind.prefix(70)) x\(Int(place.minX)) y\(Int(top)) \(Int(place.width))x\(Int(place.height)) safe \(Int(safe.top)) alpha \(view.alphaValue)\(scroll)"] : []
        return own + view.subviews.flatMap { layout($0, in: window, depth: depth + 1) }
    }

    private static func prepare(_ shot: MacWindowShot, with delegate: MacAppDelegate) async -> NSWindow? {
        let main = delegate.main
        switch shot {
        case .page(let destination):
            main.side.close()
            main.selection = .her(.memory)
            await settle()
            show(DemoChatFixtures.taskRounds(), in: main.app, actions: .demo())
            await settle()
            main.go(to: destination)
            guard main.selection == destination else { return nil }
            return place(usual)
        case .asking(let asking):
            main.side.close()
            main.selection = .her(.memory)
            await settle()
            show(DemoChatFixtures.answered(), in: main.app, actions: actions(asking))
            await settle()
            main.go(to: .her(.approvals))
            return place(usual)
        case .installing:
            main.side.close()
            main.selection = .her(.memory)
            await settle()
            main.go(to: .her(.skills))
            return place(usual)
        case .projectChanges:
            return pane(ProjectsDemo.reading())
        case .projectPlan:
            return pane(PaneStack { ProjectsDemo.planPage(ProjectsDemo.led) })
        case .phoneCall:
            return pane(PhoneCallPageDemo())
        case .project(let shot):
            main.side.close()
            main.selection = .her(.memory)
            await settle()
            show(shot == .talk ? DemoChatFixtures.projectTalk() : lineTalk(), in: main.app)
            await settle()
            switch shot {
            case .talk: main.openProject(ProjectsDemo.led)
            case .line: main.openProjectLine(ProjectLinePlace(projectId: ProjectsDemo.led, threadId: ProjectsDemo.calmLine))
            }
            return place(usual)
        case .deletion(.picking):
            let chat = ChatStore.demo(DemoChatFixtures.severalRounds())
            guard let picking = try? MacDemo.signedInMac(chat: chat, actions: { _, _ in .demo(empty: true) }) else { return nil }
            return pane(MacDemo.mainWindow(picking).environment(\.chatStartsPicking, [DemoChatFixtures.middleRunId]), size: usual)
        case .deletion(.confirm):
            return pane(ChatDeletionSheet(client: .demoRealLength(), pick: DemoChatFixtures.realLengthPick(), chooseMore: {}, close: {}, deleted: { _ in }))
        case .deletion(.days):
            return pane(DeletionPageDemo(.days))
        case .deletion(.trash):
            return pane(DeletionPageDemo(.trash))
        case .chat(let shot):
            main.side.close()
            main.selection = .her(.memory)
            await settle()
            show(state(of: shot), in: main.app, actions: shot == .approval ? .demoOpensSite(runId: DemoChatFixtures.opensSiteRunId) : .demo(empty: true))
            main.selection = .chat
            let window = place([.narrow, .narrowSteps, .tableNarrow].contains(shot) ? narrow : usual)
            await settle()
            openSide(shot, in: main)
            if shot == .tableReadingBack || shot == .tableNarrow, let window { await readBack(in: window) }
            return window
        case .settings(let tab):
            delegate.showSettings(tab)
            await settle()
            return settingsWindow
        }
    }

    private static func pane(_ page: some View, size: NSSize? = nil) -> NSWindow {
        let window = NSWindow(contentRect: NSRect(origin: NSPoint(x: 60, y: 60), size: size ?? narrow), styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: page)
        window.makeKeyAndOrderFront(nil)
        return window
    }

    private static func lineTalk() -> DemoChatState {
        var state = DemoChatFixtures.projectLineTalk()
        state.details[ProjectsDemo.calmLine] = state.details[DemoChatFixtures.osakaThreadId]
        return state
    }

    private static func actions(_ asking: MacWindowShot.Asking) -> DeviceActionsModel {
        switch asking {
        case .payment: .demoPayment(runId: DemoChatFixtures.opensSiteRunId)
        case .handOver: .demoHandOver(runId: DemoChatFixtures.opensSiteRunId)
        case .chrome: .demoMacChrome(away: false)
        case .phone: .demoPhoneCard(runId: DemoChatFixtures.opensSiteRunId)
        }
    }

    private static func state(of shot: MacWindowShot.Chat) -> DemoChatState {
        switch shot {
        case .steps, .narrow, .narrowSteps: DemoChatFixtures.answered()
        case .file: DemoChatFixtures.changedFile()
        case .background: DemoChatFixtures.backgroundWork()
        case .answering: DemoChatFixtures.answering()
        case .approval: DemoChatFixtures.opensSite()
        case .attachments: DemoChatFixtures.attachments(photos: 2)
        case .formatted: DemoChatFixtures.formatted()
        case .realLength: DemoChatFixtures.realLength()
        case .table, .tableReadingBack, .tableNarrow: DemoChatFixtures.tableWithCode()
        case .project: DemoChatFixtures.aboutProject(ProjectsDemo.done)
        case .empty: DemoChatFixtures.empty()
        }
    }

    private static func openSide(_ shot: MacWindowShot.Chat, in main: MacMainModel) {
        guard let chat = main.app.chat else { return }
        switch shot {
        case .steps, .narrowSteps: main.side.showDemoSteps(of: chat, in: DemoChatFixtures.osakaThreadId)
        case .file: main.side.showDemoFile(of: chat, in: DemoChatFixtures.osakaThreadId)
        case .background: main.side.showBackground()
        default: break
        }
    }

    private static func staysOpen(_ shot: MacWindowShot, in main: MacMainModel) async -> Bool {
        guard case .chat(let chat) = shot, [.steps, .narrowSteps, .file, .background].contains(chat) else { return true }
        await settle()
        return main.side.isOpen
    }

    private static func readBack(in window: NSWindow) async {
        guard let content = window.contentView, let chat = scrollers(in: content).max(by: { $0.frame.width < $1.frame.width }) else { return }
        let clip = chat.contentView
        clip.scroll(to: NSPoint(x: clip.bounds.minX, y: max(0, clip.bounds.minY - readBackBy)))
        chat.reflectScrolledClipView(clip)
        await settle()
    }

    private static func scrollers(in view: NSView) -> [NSScrollView] {
        let inside = view.subviews.flatMap(scrollers)
        return (view as? NSScrollView).map { [$0] + inside } ?? inside
    }

    private static func settle() async {
        try? await Task.sleep(for: .milliseconds(400))
    }

    private static var mainWindow: NSWindow? {
        NSApp.windows.first { $0.identifier?.rawValue.contains(MacScenes.mainWindow) == true }
    }

    private static var settingsWindow: NSWindow? {
        NSApp.windows.first { $0.isVisible && $0 != mainWindow && $0.styleMask.contains(.titled) }
    }

    private static func place(_ size: NSSize) -> NSWindow? {
        guard let window = mainWindow else { return nil }
        window.setFrame(NSRect(origin: NSPoint(x: 60, y: 60), size: size), display: true)
        window.makeKeyAndOrderFront(nil)
        return window
    }

    private static func capture(_ window: NSWindow, as file: URL) async {
        try? await Task.sleep(for: .seconds(1.2))
        let shot = Process()
        shot.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
        shot.arguments = ["-x", "-o", "-l\(window.windowNumber)", file.path]
        try? shot.run()
        shot.waitUntilExit()
        guard !FileManager.default.fileExists(atPath: file.path),
              let view = window.contentView?.superview ?? window.contentView,
              let bitmap = view.bitmapImageRepForCachingDisplay(in: view.bounds)
        else { return }
        view.cacheDisplay(in: view.bounds, to: bitmap)
        try? bitmap.representation(using: .png, properties: [:])?.write(to: file)
    }
}
#endif
