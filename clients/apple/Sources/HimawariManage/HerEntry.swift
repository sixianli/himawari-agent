import HimawariDesign
import SwiftUI

enum HerEntryGroup: String, CaseIterable, Sendable {
    case own
    case more
    case using
    case guarding
    case about

    static let onHerPage: [HerEntryGroup] = [.own, .more]
    static let inSettings: [HerEntryGroup] = [.using, .guarding, .about]

    var title: String? {
        self == .guarding ? M.safetyAndPrivacyTitle : nil
    }
}

enum HerEntry: String, CaseIterable, Sendable {
    case memory
    case skills
    case files
    case projects
    case tasks
    case doneActions
    case owed
    case timers
    case mailbox
    case settings
    case developer
    case personalization
    case notifications
    case voice
    case dataAndApps
    case passwords
    case noMoreAsking
    case yourData
    case devices
    case about

    var group: HerEntryGroup {
        switch self {
        case .memory, .skills, .files, .projects, .tasks, .doneActions, .owed, .timers, .mailbox: .own
        case .settings, .developer: .more
        case .personalization, .notifications, .voice, .dataAndApps: .using
        case .passwords, .noMoreAsking, .yourData, .devices: .guarding
        case .about: .about
        }
    }

    var title: String {
        switch self {
        case .memory: M.memoryTitle
        case .skills: M.skillsTitle
        case .files: M.filesTitle
        case .projects: M.projectsTitle
        case .tasks: M.tasksTitle
        case .doneActions: M.doneActionsTitle
        case .owed: M.owedTitle
        case .timers: M.timersTitle
        case .mailbox: M.mailboxTitle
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
        case .memory: .brain
        case .skills: .book
        case .files: .photo
        case .projects: .code
        case .tasks: .listCheck
        case .doneActions: .history
        case .owed: .receipt
        case .timers: .alarm
        case .mailbox: .mail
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

    static func entries(in group: HerEntryGroup) -> [HerEntry] {
        allCases.filter { $0.group == group }
    }
}

extension EnvironmentValues {
    @Entry var herInSidebar = false
}
