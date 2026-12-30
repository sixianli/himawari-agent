import HimawariDesign
import SwiftUI

enum HerEntryGroup: String, CaseIterable, Sendable {
    case matters
    case own
    case kept
    case more
    case using
    case guarding
    case about

    static let onTasksPage: [HerEntryGroup] = [.matters]
    static let onHerPage: [HerEntryGroup] = [.own, .kept, .more]
    static let inSettings: [HerEntryGroup] = [.using, .guarding, .about]

    var title: String? {
        self == .guarding ? M.safetyAndPrivacyTitle : nil
    }
}

enum HerEntry: String, CaseIterable, Sendable {
    case timers
    case tasks
    case doneActions
    case owed
    case soul
    case memory
    case skills
    case files
    case projects
    case mailbox
    case phone
    case settings
    case personalization
    case notifications
    case voice
    case dataAndApps
    case passwords
    case noMoreAsking
    case yourData
    case devices
    case about
    case developer

    var group: HerEntryGroup {
        switch self {
        case .timers, .tasks, .doneActions, .owed: .matters
        case .soul, .memory, .skills: .own
        case .files, .projects, .mailbox, .phone: .kept
        case .settings: .more
        case .personalization, .notifications, .voice, .dataAndApps: .using
        case .passwords, .noMoreAsking, .yourData, .devices: .guarding
        case .about, .developer: .about
        }
    }

    var title: String {
        switch self {
        case .soul: M.soulTitle
        case .memory: M.memoryTitle
        case .skills: M.skillsTitle
        case .files: M.filesTitle
        case .projects: M.projectsTitle
        case .tasks: M.allTasksTitle
        case .doneActions: M.doneActionsTitle
        case .owed: M.owedTitle
        case .timers: M.timersTitle
        case .mailbox: M.mailboxTitle
        case .phone: M.phoneTitle
        case .settings: M.settingsTitle
        case .developer: M.developerTitle
        case .personalization: M.personalizationTitle
        case .notifications: M.notificationsTitle
        case .voice: M.voiceTitle
        case .dataAndApps: M.dataAndAppsTitle
        case .passwords: M.vaultTitle
        case .noMoreAsking: M.allowancesTitle
        case .yourData: M.yourDataTitle
        case .devices: M.devicesTitle
        case .about: M.aboutTitle
        }
    }

    var icon: IconName {
        switch self {
        case .soul: .flower
        case .memory: .brain
        case .skills: .book
        case .files: .photo
        case .projects: .code
        case .tasks: .listCheck
        case .doneActions: .history
        case .owed: .receipt
        case .timers: .alarm
        case .mailbox: .mail
        case .phone: .phone
        case .settings: .settings
        case .developer: .terminal2
        case .personalization: .user
        case .notifications: .bell
        case .voice: .microphone
        case .dataAndApps: .apps
        case .passwords: .key
        case .noMoreAsking: .shieldCheck
        case .yourData: .download
        case .devices: .deviceMobilePlain
        case .about: .infoCircle
        }
    }

    static func entries(on page: [HerEntryGroup]) -> [HerEntry] {
        page.flatMap { entries(in: $0) }
    }

    static func entries(in group: HerEntryGroup) -> [HerEntry] {
        allCases.filter { $0.group == group }
    }
}

extension EnvironmentValues {
    @Entry var herInSidebar = false
}
