#if os(macOS) && DEBUG
import AppKit
import HimawariChat
import HimawariCore
import HimawariDesign
import HimawariManage
import HimawariShell
import SwiftUI

enum MacDemoScene: String, CaseIterable {
    case inputBar = "mac-1-input-bar"
    case inputBarAnswer = "mac-1b-input-bar-answer"
    case inputBarSecret = "mac-1c-input-bar-password"
    case dropFile = "mac-2-drop-file"
    case checklist = "mac-3-checklist"
    case checklistOpen = "mac-3b-checklist-one-by-one"
    case shortcutTaken = "mac-6b-settings-shortcut-taken"
    case messagesOn = "mac-6c-settings-messages-on"
    case messagesNoAccess = "mac-6d-settings-messages-no-access"
    case chromeConnected = "mac-6f-settings-chrome-connected"
    case appsNotGiven = "mac-6i-settings-apps-not-given"
    case chatMacApp = "mac-8g-chat-mac-app"
    case chromeGuide = "mac-6g-chrome-guide"
    case chromeGuideDone = "mac-6h-chrome-guide-done"
    case pairing = "mac-7-pairing"
    case chatApproval = "mac-8-chat-approval"
    case chatNothingToApprove = "mac-8b-chat-nothing-to-approve"
    case chatTable = "mac-8d-chat-table"
    case chatTwoQuestions = "mac-8e-chat-two-questions"
    case chatAnsweredBelow = "mac-8f-chat-answered-below"
    case chatApprovalBehind = "mac-8c-chat-approval-behind-another-window"

    var inFront: Bool { self != .chatApprovalBehind }

    var settles: TimeInterval {
        switch self {
        case .chatApproval, .chatNothingToApprove, .chatApprovalBehind, .chatMacApp, .chatTable, .chatTwoQuestions, .chatAnsweredBelow: 3
        default: 0.4
        }
    }

    static let argument = "-HimawariMacDemo"

    static var requestedOutput: URL? {
        let arguments = ProcessInfo.processInfo.arguments
        guard let index = arguments.firstIndex(of: argument), arguments.indices.contains(index + 1) else { return nil }
        return URL(fileURLWithPath: arguments[index + 1], isDirectory: true)
    }
}

final class MacDemoWindow: NSWindow {
    init(contentRect: NSRect, styleMask: NSWindow.StyleMask) {
        super.init(contentRect: contentRect, styleMask: styleMask, backing: .buffered, defer: false)
        isReleasedWhenClosed = false
    }

    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
}

@MainActor
enum MacDemo {
    static let answerSentence = "配对超时后 transport 先把 request 置空，第二行的强制解包 request! 就在空值上崩了。把 sign 的结果用 guard let 接住，失败时直接把状态改成 .expired 再返回。"

    static let sentence = "田中把周五的会改到 15:00\n出门提醒要跟着改吗"

    static func home() -> HomeSnapshot {
        let json = """
        {"items":[{"key":"demo:1","kind":"approval","awaitsOwner":true,"sentence":"\(sentence.replacingOccurrences(of: "\n", with: "\\n"))","actions":[
          {"action":"denied","label":"不用","polarity":"negative","ownerPresence":false,"binding":"a"},
          {"action":"approved","label":"改到 9:40","polarity":"positive","ownerPresence":false,"binding":"b"}]}],
         "awaitingCount":1,"revision":"demo"}
        """
        return try! JSONDecoder().decode(HomeSnapshot.self, from: Data(json.utf8))
    }

    static func settings(seesMessages: Bool = false) -> MacAccessSettings {
        let home = FileManager.default.homeDirectoryForCurrentUser
        return MacAccessSettings(
            folders: [
                FolderGrant(id: "d", path: home.appendingPathComponent("Downloads").path, access: .readWrite),
                FolderGrant(id: "w", path: home.appendingPathComponent("Documents").path, access: .read),
            ],
            apps: [
                AppGrant(bundleId: "com.apple.finder", name: "访达"),
                AppGrant(bundleId: "com.apple.iCal", name: "日历"),
                AppGrant(bundleId: "com.apple.reminders", name: "提醒事项"),
            ],
            seesMessages: seesMessages
        )
    }

    static let checklist = ChangeList(
        id: "demo",
        title: "整理“下载”文件夹\n要动 44 个文件",
        rows: [
            ChangeRow(icon: "folder-symlink", text: "移动 38 个", note: "到 文稿 / 发票、报价、截图"),
            ChangeRow(icon: "pencil", text: "改名 6 个", note: "名字前加上日期"),
            ChangeRow(icon: "trash", text: "删除 0 个", note: "要删会单独问你"),
        ],
        items: [
            "发票_ANA_1028.pdf → 文稿 / 发票",
            "报价单 11 月.xlsx → 文稿 / 报价",
            "截屏 2026-11-12 10.31.04.png → 文稿 / 截图",
            "IMG_2231.HEIC → 2026-11-02 IMG_2231.HEIC",
        ]
    )

    static func signedInMac(chat: ChatStore, actions: (AppModel, LocalStore) -> DeviceActionsModel) throws -> MacMainModel {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("mac-demo-\(UUID().uuidString)", isDirectory: true)
        let store = try FileLocalStore(directory: folder)
        try store.write(MainThreadLookup.rememberedName, Data(DemoChatFixtures.osakaThreadId.utf8))
        let app = AppModel.demo(.active, host: "himawari.example.com", kind: .mac)
        app.useDemoDeviceStore(store)
        app.useDemoChat(chat, actions: actions(app, store))
        return MacMainModel(app: app)
    }

    static func mainWindow(_ main: MacMainModel) -> some View {
        MacMainView(main: main, register: { _, _ in })
            .frame(width: DesignTokens.Mac.windowWidth, height: DesignTokens.Mac.windowHeight)
    }

    private static func chatWindow(waiting: Bool, chat: DemoChatState? = nil) -> AnyView {
        let main = try? signedInMac(chat: .demo(chat ?? DemoChatFixtures.opensSite(waiting: waiting))) { _, _ in
            .demoOpensSite(runId: DemoChatFixtures.opensSiteRunId, waiting: waiting)
        }
        return main.map { AnyView(mainWindow($0)) } ?? AnyView(EmptyView())
    }

    private static func settingsPage(_ page: some View) -> AnyView {
        AnyView(page.frame(width: DesignTokens.Mac.settingsWidth, height: DesignTokens.Mac.settingsHeight))
    }

    static func view(for scene: MacDemoScene) -> AnyView {
        let app = AppModel.demo(scene == .pairing ? .signedOut(nil) : .active, host: "himawari.example.com", kind: .mac)
        let messagesOn = scene == .messagesOn || scene == .messagesNoAccess
        let store = MacSettingsStore(demo: settings(seesMessages: messagesOn), messagesReadable: scene != .messagesNoAccess)
        let input = InputBarModel(api: app.api, chat: { nil }, mainThread: { DemoChatFixtures.osakaThreadId }, limits: { nil })
        switch scene {
        case .inputBar, .inputBarAnswer:
            input.begin(with: ContextSnapshot(frontApp: FrontApp(name: "Xcode", bundleId: "com.apple.dt.Xcode"), selection: "let request = try? await signer.sign(code)\nlet reply = await transport.send(request!)\nif reply.expired { state = .expired }\ntimer.invalidate()"), seesFrontmost: true)
            input.draft = "这段为什么配对超时后会崩"
            if scene == .inputBarAnswer {
                input.preview(question: input.draft, answer: answerSentence)
            }
            return AnyView(InputBarView(model: input, submit: {}, openMain: {}, close: {}))
        case .inputBarSecret:
            input.begin(with: ContextSnapshot(), seesFrontmost: true)
            input.draft = "星の映画館的密码是Blue7River，看看有没有新券"
            input.send()
            return AnyView(InputBarView(model: input, submit: {}, openMain: {}, close: {}).environment(\.chatKeepsSecret, { _, _, _ in AnyView(EmptyView()) }))
        case .dropFile:
            let file = FileManager.default.temporaryDirectory.appendingPathComponent("报价单 11 月.xlsx")
            try? Data([0x50, 0x4b, 0x03, 0x04]).write(to: file)
            input.begin(with: ContextSnapshot(), seesFrontmost: true)
            input.add(pieces: [ContextGathering.filePiece(file, source: .droppedFile, bytes: ContextGathering.fileSize(file))])
            input.draft = "和上个月的差在哪"
            return AnyView(InputBarView(model: input, submit: {}, openMain: {}, close: {}))
        case .checklist, .checklistOpen:
            return AnyView(ChecklistView(list: checklist, expanded: scene == .checklistOpen, decline: {}, approve: {}))
        case .shortcutTaken:
            return settingsPage(MacGeneralSettings(store: store, shortcutState: .taken(.optionSpace), updater: nil))
        case .messagesOn, .messagesNoAccess:
            return settingsPage(MacAccessSettingsPage(store: store, chrome: MacChromeModel(demo: .notInstalled)))
        case .chromeConnected:
            return settingsPage(MacAccessSettingsPage(store: store, chrome: MacChromeModel(demo: .connected)))
        case .appsNotGiven:
            return settingsPage(MacAccessSettingsPage(store: MacSettingsStore(demo: settings(), uncontrolled: ["com.apple.iCal"]), chrome: MacChromeModel(demo: .connected)))
        case .chatMacApp:
            let main = try? signedInMac(chat: .demo(DemoChatFixtures.opensMacApp())) { _, _ in .demoMacApp(runId: DemoChatFixtures.opensSiteRunId, onThisMac: true) }
            return main.map { AnyView(mainWindow($0)) } ?? AnyView(EmptyView())
        case .chromeGuide, .chromeGuideDone:
            return AnyView(MacChromeGuide(chrome: MacChromeModel(demo: scene == .chromeGuide ? .notInstalled : .connected), close: {})
                .background(Color.hmBackground))
        case .pairing:
            return AnyView(MacSignInWindow(model: app))
        case .chatApproval, .chatNothingToApprove, .chatApprovalBehind:
            return chatWindow(waiting: scene != .chatNothingToApprove)
        case .chatTable:
            return chatWindow(waiting: false, chat: DemoChatFixtures.phraseTable())
        case .chatTwoQuestions:
            return chatWindow(waiting: false, chat: DemoChatFixtures.twoQuestions(.bothAnswered))
        case .chatAnsweredBelow:
            return chatWindow(waiting: false, chat: DemoChatFixtures.twoQuestions(.secondAnsweredFirst))
        }
    }

    private static func photograph(_ window: NSWindow, to picture: URL) -> Bool {
        let camera = Process()
        camera.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
        camera.arguments = ["-x", "-o", "-l\(window.windowNumber)", picture.path]
        do { try camera.run() } catch { return false }
        camera.waitUntilExit()
        return camera.terminationStatus == 0 && FileManager.default.fileExists(atPath: picture.path)
    }

    private static func draw(_ host: NSView, to picture: URL) {
        guard let bitmap = host.bitmapImageRepForCachingDisplay(in: host.bounds) else { return }
        host.cacheDisplay(in: host.bounds, to: bitmap)
        try? bitmap.representation(using: .png, properties: [:])?.write(to: picture)
    }

    private static func live(for seconds: TimeInterval) {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end {
            guard let event = NSApp.nextEvent(matching: .any, until: end, inMode: .default, dequeue: true) else { continue }
            NSApp.sendEvent(event)
        }
    }

    static func record(into folder: URL) {
        NSApp.setActivationPolicy(.regular)
        NSApp.activate(ignoringOtherApps: true)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        for (appearance, suffix) in [(NSAppearance.Name.aqua, "light"), (.darkAqua, "dark")] {
            NSApp.appearance = NSAppearance(named: appearance)
            for scene in MacDemoScene.allCases {
                let host = NSHostingView(rootView: view(for: scene)
                    .padding(DesignTokens.Mac.guideEdge)
                    .background(Color.hmGlow))
                let size = host.fittingSize
                let window = MacDemoWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless])
                window.appearance = NSAppearance(named: appearance)
                window.contentView = host
                host.layoutSubtreeIfNeeded()
                window.makeFirstResponder(nil)
                window.makeKeyAndOrderFront(nil)
                let other = MacDemoWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.titled])
                if !scene.inFront { other.makeKeyAndOrderFront(nil) }
                live(for: scene.settles)
                let picture = folder.appendingPathComponent("\(scene.rawValue)-\(suffix).png")
                let onScreen = photograph(window, to: picture)
                print("MAC_SCENE \(scene.rawValue)-\(suffix) app=\(NSApp.isActive) front=\(window.isKeyWindow) photographed=\(onScreen)")
                if !onScreen { draw(host, to: picture) }
                other.orderOut(nil)
                window.orderOut(nil)
            }
        }
    }
}
#endif
