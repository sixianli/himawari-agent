import HimawariCore
import HimawariDesign
import SwiftUI

struct HerEntryRows: View {
    let groups: [HerEntryGroup]
    let workspace: HerWorkspace
    let doors: HerDoors

    var body: some View {
        ForEach(groups, id: \.self) { group in
            let shown = HerEntry.entries(in: group).filter { workspace.isAvailable($0, doors: doors) }
            if !shown.isEmpty {
                Section {
                    ForEach(shown, id: \.self) { entry in
                        row(entry)
                    }
                } header: {
                    if let title = group.title {
                        Text(title).foregroundStyle(Color.hmMuted)
                    }
                }
            }
        }
    }

    private func row(_ entry: HerEntry) -> some View {
        NavigationLink(value: entry.page) {
            HerEntryLabel(entry: entry) { value(entry) }
        }
    }

    private func value(_ entry: HerEntry) -> String? {
        switch entry {
        case .mailbox: workspace.mailboxPausedWords
        case .phone: workspace.phoneOffWords
        default: nil
        }
    }
}

extension HerEntry {
    var page: HerPage.Page {
        switch self {
        case .soul: .soul
        case .memory: .memory
        case .skills: .skills
        case .settings: .settings
        case .files: .files
        case .projects: .projects
        case .tasks: .tasks
        case .doneActions: .doneActions
        case .owed: .owed
        case .timers: .timers
        case .mailbox: .mailbox
        case .phone: .phone
        case .personalization: .personalization
        case .notifications: .notifications
        case .voice: .voice
        case .dataAndApps: .dataAndApps
        case .passwords: .vault(.list)
        case .noMoreAsking: .allowances
        case .yourData: .yourData
        case .devices: .devices
        case .about: .about
        case .developer: .developer
        }
    }
}
