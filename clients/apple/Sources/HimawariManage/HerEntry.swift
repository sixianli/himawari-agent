import HimawariDesign

enum HerEntryGroup: String, CaseIterable, Sendable {
    case files
    case using
    case guarding
    case about
    case developer
}

enum HerEntry: String, CaseIterable, Sendable {
    case files
    case tasks
    case doneActions
    case timers
    case mailbox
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
        case .files, .tasks, .doneActions, .timers, .mailbox: .files
        case .personalization, .notifications, .voice, .dataAndApps: .using
        case .passwords, .noMoreAsking, .yourData, .devices: .guarding
        case .about: .about
        case .developer: .developer
        }
    }

    var title: String {
        switch self {
        case .files: M.filesTitle
        case .tasks: M.tasksTitle
        case .doneActions: M.doneActionsTitle
        case .timers: M.timersTitle
        case .mailbox: M.mailboxTitle
        case .personalization: M.personalizationTitle
        case .notifications: M.notificationsTitle
        case .voice: M.voiceTitle
        case .dataAndApps: M.dataAndAppsTitle
        case .passwords: M.vaultTitle
        case .noMoreAsking: M.allowancesTitle
        case .yourData: M.yourDataTitle
        case .devices: M.devicesTitle
        case .about: M.aboutTitle
        case .developer: M.developerTitle
        }
    }

    var icon: IconName {
        switch self {
        case .files: .photo
        case .tasks: .listCheck
        case .doneActions: .history
        case .timers: .alarm
        case .mailbox: .mail
        case .personalization: .user
        case .notifications: .bell
        case .voice: .microphone
        case .dataAndApps: .apps
        case .passwords: .key
        case .noMoreAsking: .shieldCheck
        case .yourData: .download
        case .devices: .deviceMobilePlain
        case .about: .infoCircle
        case .developer: .code
        }
    }

    static func entries(in group: HerEntryGroup) -> [HerEntry] {
        allCases.filter { $0.group == group }
    }
}
