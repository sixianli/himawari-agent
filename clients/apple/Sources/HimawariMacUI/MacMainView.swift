#if os(macOS)
import HimawariChat
import HimawariCore
import HimawariDesign
import HimawariManage
import HimawariShell
import SwiftUI

struct MacMainView: View {
    @Bindable var main: MacMainModel
    let register: @MainActor (OpenWindowAction, OpenSettingsAction) -> Void
    @Environment(\.openWindow) private var openWindow
    @Environment(\.openSettings) private var openSettings
    @Environment(\.dismissWindow) private var dismissWindow

    var body: some View {
        Group {
            if main.isSignedIn, let chat = main.app.chat {
                NavigationSplitView(columnVisibility: sidebarVisibility) {
                    sidebar
                        .navigationSplitViewColumnWidth(
                            min: DesignTokens.Mac.sidebarMinWidth,
                            ideal: DesignTokens.Mac.sidebarWidth,
                            max: DesignTokens.Mac.sidebarMaxWidth
                        )
                } detail: {
                    detail(chat: chat)
                }
                .frame(minWidth: DesignTokens.Mac.windowMinWidth, minHeight: DesignTokens.Mac.windowMinHeight)
                .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { main.resized(to: $0) }
                .onChange(of: main.side.openings) { main.sideOpened() }
                .onChange(of: main.side.isOpen) { main.settleColumns() }
                .onChange(of: main.destinations) { main.leaveWhatIsGone() }
            } else {
                Color.clear
                    .onAppear { dismissWindow(id: MacScenes.mainWindow) }
            }
        }
        .onAppear { register(openWindow, openSettings) }
        .task(id: main.app.phase) { await main.syncWithSignIn() }
    }

    private var sidebarVisibility: Binding<NavigationSplitViewVisibility> {
        Binding(
            get: { main.showsSidebar ? .all : .detailOnly },
            set: { main.showsSidebar = $0 != .detailOnly }
        )
    }

    private var sidebar: some View {
        List(selection: Binding(get: { main.selection }, set: { if let chosen = $0 { main.selection = chosen } })) {
            row(.chat)
            ForEach(main.herGroups.joined().filter { $0.group == .waiting }, id: \.self) { row(.her($0)) }
            ForEach(main.herGroups.filter { $0.first?.group != .waiting }, id: \.self) { sections in
                Section {
                    ForEach(sections, id: \.self) { row(.her($0)) }
                } header: {
                    if sections.first?.group == .things { Text(L.text("sidebar.her")).foregroundStyle(Color.hmMuted) }
                }
            }
        }
        .listStyle(.sidebar)
    }

    private func row(_ destination: MacDestination) -> some View {
        Label {
            Text(destination.title)
        } icon: {
            Icon(destination.icon, size: DesignTokens.Mac.sidebarIcon)
        }
        .badge(badge(destination))
        .tag(destination)
        .accessibilityIdentifier("sidebar.\(destination.id)")
    }

    private func badge(_ destination: MacDestination) -> Text? {
        switch main.badge(for: destination) {
        case .count(let count): Text(count, format: .number)
        case .words(let words): Text(words)
        case nil: nil
        }
    }

    @ViewBuilder
    private func detail(chat: ChatStore) -> some View {
        switch main.selection {
        case .chat:
            MainChatPane(
                model: main.app,
                chat: chat,
                openApprovals: { main.openApprovals() },
                openMemoryBatch: { main.openMemoryBatch($0) },
                openModels: { main.openModels() },
                openSkill: { main.openSkill($0) },
                openDoneActions: { main.openDoneActions() },
                openOwed: { main.openOwed($0) },
                openProject: { main.openProject($0) },
                projects: main.workspace?.projects,
                foundThread: { main.foundThread($0) }
            )
            .environment(\.chatSide, main.side)
        case .her(let section):
            if let workspace = main.workspace {
                HerSectionPane(
                    model: main.app,
                    section: section,
                    workspace: workspace,
                    doors: main.doors,
                    openChat: { main.selection = .chat }
                )
                .id(section)
            }
        }
    }
}

extension MacDestination {
    var id: String {
        switch self {
        case .chat: "chat"
        case .her(let section): section.rawValue
        }
    }
}
#endif
