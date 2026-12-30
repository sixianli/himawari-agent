#if os(macOS) && DEBUG
import HimawariCore
import SwiftUI

extension HerWorkspace {
    public static func macDemo(skills: Bool = true, projects: Bool = true, owed: OwedStore? = nil, installing: Bool = false) -> HerWorkspace {
        HerWorkspace(
            settings: ManageDemo.settingsStore(),
            memory: ManageDemo.memoryStore(batches: true),
            soul: SoulStore(shelf: .demo()),
            skills: SkillsStore(shelf: skills ? (installing ? .demo() : .demoInstalled()) : nil),
            quietHours: QuietHoursStore(gateway: ManageDemo.gateway()),
            gateway: ManageDemo.gateway(),
            timers: .demo(),
            mailbox: .demo(),
            doneActions: .demo(),
            owed: owed ?? .demoWaiting(ready: true),
            connections: ConnectionsDemo.store(),
            agents: ConnectionsDemo.agents(),
            gmail: ConnectionsDemo.gmail(),
            personal: ManageDemo.personalStore(),
            files: ManageDemo.latestFileStore(),
            projects: projects ? ProjectsDemo.store(listsLed: true) : nil,
            vault: AnyView(EmptyView())
        )
    }
}
#endif
