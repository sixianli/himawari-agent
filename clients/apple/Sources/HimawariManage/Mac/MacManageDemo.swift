#if os(macOS) && DEBUG
import HimawariCore
import SwiftUI

extension HerWorkspace {
    public static func macDemo(skills: Bool = true) -> HerWorkspace {
        HerWorkspace(
            settings: ManageDemo.settingsStore(),
            memory: ManageDemo.memoryStore(batches: true),
            skills: SkillsStore(shelf: skills ? .demo() : nil),
            quietHours: QuietHoursStore(gateway: ManageDemo.gateway()),
            gateway: ManageDemo.gateway(),
            timers: .demo(),
            mailbox: .demo(),
            doneActions: .demo(),
            connections: ConnectionsDemo.store(),
            agents: ConnectionsDemo.agents(),
            gmail: ConnectionsDemo.gmail(),
            personal: ManageDemo.personalStore(),
            files: ManageDemo.latestFileStore(),
            vault: AnyView(EmptyView())
        )
    }
}
#endif
