#if os(macOS) && DEBUG
import HimawariCore
import HimawariDesign
import SwiftUI

extension HerWorkspace {
    public static func macDemo(skills: Bool = true, projects: Bool = true, owed: OwedStore? = nil, installing: Bool = false) -> HerWorkspace {
        HerWorkspace(
            settings: ManageDemo.settingsStore(),
            memory: ManageDemo.memoryStore(batches: true),
            soul: SoulStore(shelf: .demo()),
            skills: SkillsStore(shelf: skills ? (installing ? .demo() : .demoInstalled()) : nil),
            quietHours: QuietHoursStore(gateway: ManageDemo.gateway()),
            gateway: ManageDemo.gateway(chatDeletions: .realLength()),
            timers: .demo(),
            mailbox: .demo(),
            phone: .demo(),
            doneActions: .demo(),
            owed: owed ?? .demoWaiting(ready: true),
            connections: ConnectionsDemo.store(),
            agents: ConnectionsDemo.agents(),
            gmail: ConnectionsDemo.gmail(),
            personal: ManageDemo.personalStore(),
            files: ManageDemo.latestFileStore(),
            projects: projects ? ProjectsDemo.store(listsLed: true) : nil,
            vault: AnyView(EmptyView()),
            accountCloser: DemoAccountCloser()
        )
    }
}

public struct PhoneCallPageDemo: View {
    @State private var store = PhoneStore.demo()

    public init() {}

    public var body: some View {
        MacPhonePage(store: store, opens: .call(PhoneStore.demoBookedId))
    }
}

public struct DeletionPageDemo: View {
    public enum Shown: Sendable {
        case days
        case trash
    }

    private let shown: Shown
    @State private var workspace = HerWorkspace.macDemo()
    @State private var path: [HerPage.Page] = []

    public init(_ shown: Shown) {
        self.shown = shown
    }

    public var body: some View {
        NavigationStack(path: $path) {
            HerDestination(page: shown == .days ? .chatDays : .chatTrash, workspace: workspace, doors: HerDoors(actions: nil, talk: { _ in }, openChat: {}, removedThisDevice: {}, accountClosed: { _ in }), path: $path)
        }
    }
}
#endif
