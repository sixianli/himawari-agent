#if os(macOS)
import HimawariChat
import HimawariDesign
import HimawariManage
import SwiftUI

public struct MacScenes: Scene {
    static let mainWindow = "main"
    private let delegate: MacAppDelegate

    public init(delegate: MacAppDelegate) {
        self.delegate = delegate
    }

    public var body: some Scene {
        Window(L.text("app.name"), id: Self.mainWindow) {
            MacMainView(main: delegate.main) { delegate.register($0, $1) }
        }
        .defaultSize(width: DesignTokens.Mac.windowWidth, height: DesignTokens.Mac.windowHeight)
        .windowResizability(.contentMinSize)
        .commands { MacCommands(delegate: delegate) }
        WindowGroup(id: ProjectRunning.window, for: ProjectRunning.self) { asked in
            ProjectProgramWindow(running: asked.wrappedValue, projects: delegate.main.workspace?.projects)
        }
        .defaultSize(width: DesignTokens.Mac.windowWidth, height: DesignTokens.Mac.windowHeight)
        .windowResizability(.contentMinSize)
        .restorationBehavior(.disabled)
        .commandsRemoved()
        Settings {
            MacSettingsWindow(menu: delegate.menu, main: delegate.main, updater: delegate.updater)
        }
        .windowResizability(.contentSize)
    }
}

struct MacCommands: Commands {
    let delegate: MacAppDelegate

    var body: some Commands {
        CommandGroup(replacing: .appInfo) {
            Button(L.text("menu.about")) { delegate.showSettings(.her(.about)) }
        }
        CommandGroup(after: .appInfo) {
            if let updater = delegate.updater {
                Button(L.text("menu.checkForUpdates")) { updater.checkForUpdates() }
                    .disabled(!updater.canCheck)
            }
        }
        MacChatCommands()
        MacZoomCommands()
        SidebarCommands()
        MacGoCommands(main: delegate.main)
    }
}

struct MacChatCommands: Commands {
    @FocusedValue(\.chatCommands) private var chat

    var body: some Commands {
        CommandGroup(replacing: .newItem) {
            Button(L.text("menu.addAttachment")) { chat?.addAttachment?() }
                .keyboardShortcut("o")
                .disabled(chat?.addAttachment == nil)
        }
        CommandMenu(L.text("menu.chat")) {
            Button(L.text("menu.background")) { chat?.showBackground?() }
                .keyboardShortcut("b", modifiers: [.command, .shift])
                .disabled(chat?.showBackground == nil)
            Button(L.text("panel.stop")) { chat?.stop?() }
                .keyboardShortcut(".")
                .disabled(chat?.stop == nil)
        }
    }
}

struct MacZoomCommands: Commands {
    private let preferences = AppearancePreferences.shared

    var body: some Commands {
        CommandGroup(before: .sidebar) {
            let step = preferences.chatSizeStep
            Button(L.text("menu.zoomIn")) { preferences.choose(chatSizeStep: step + 1) }
                .keyboardShortcut("+")
                .disabled(step >= ChatTextSize.steps.upperBound)
            Button(L.text("menu.zoomOut")) { preferences.choose(chatSizeStep: step - 1) }
                .keyboardShortcut("-")
                .disabled(step <= ChatTextSize.steps.lowerBound)
            Button(L.text("menu.actualSize")) { preferences.choose(chatSizeStep: ChatTextSize.standard) }
                .keyboardShortcut("0")
                .disabled(step == ChatTextSize.standard)
            Divider()
        }
    }
}

struct MacGoCommands: Commands {
    static let numbered = 9
    let main: MacMainModel

    var body: some Commands {
        CommandMenu(L.text("menu.go")) {
            let destinations = main.destinations
            ForEach(destinations.indices, id: \.self) { index in
                let destination = destinations[index]
                Button(destination.title) { main.go(to: destination) }
                    .keyboardShortcut(Self.shortcut(index))
            }
        }
    }

    static func shortcut(_ index: Int) -> KeyboardShortcut? {
        index < numbered ? KeyboardShortcut(KeyEquivalent(Character(String(index + 1))), modifiers: .command) : nil
    }
}
#endif
