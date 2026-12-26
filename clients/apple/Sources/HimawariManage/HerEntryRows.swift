import HimawariCore
import HimawariDesign
import SwiftUI

struct HerEntryRows: View {
    let groups: [HerEntryGroup]
    let workspace: HerWorkspace
    let doors: HerDoors
    var doing = HerNow.quiet

    var body: some View {
        ForEach(groups, id: \.self) { group in
            let shown = HerEntry.entries(in: group).filter { workspace.isAvailable($0, doors: doors) }
            if !shown.isEmpty {
                Section {
                    ForEach(shown, id: \.self) { entry in
                        row(entry)
                        if entry == .files, showsLatestFiles {
                            LatestFilesStrip(store: workspace.files)
                        }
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
        .listRowSeparator(entry == .files && showsLatestFiles ? .hidden : .automatic, edges: .bottom)
    }

    private var showsLatestFiles: Bool {
        #if os(iOS)
        !workspace.files.latest.isEmpty || workspace.files.latestPhase == .loading
        #else
        false
        #endif
    }

    private func value(_ entry: HerEntry) -> String? {
        switch entry {
        case .tasks:
            let running = doing.runningRounds()
            return running > 0 ? M.tasksRunning(running) : nil
        case .timers:
            return workspace.timers.nextAt().map { M.dayAndTime($0, now: Date()) }
        case .mailbox:
            return workspace.mailboxPausedWords
        case .owed:
            return workspace.owedReadyWords
        default:
            return nil
        }
    }
}

extension HerEntry {
    var page: HerPage.Page {
        switch self {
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
