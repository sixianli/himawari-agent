#if DEBUG
import Foundation
import HimawariCore
import HimawariDesign
import SwiftUI

public enum ManageDemoScreen: String, CaseIterable, Sendable {
    case memory = "05-memory"
    case memoryWithoutRules = "05-memory-without-rules"
    case memoryTopic = "next-22-memory-topic"
    case memoryPaused = "next-22-memory-paused"
    case memoryDetail = "06-memory-detail"
    case memoryEdit = "18-memory-more-1-edit"
    case deviceAbilities = "19-settings-more-1-abilities"
    case her = "next-3-her"
    case herSettings = "next-3-her-settings"
    case herApprovals = "next-3-her-approvals"
    case herWaiting = "next-15-her-waiting"
    case herApprovalFromPush = "next-20-her-approval-from-push"
    case herApprovalsOffline = "next-20-her-approvals-offline"
    case herApprovalsRefused = "next-20-her-approvals-refused"
    case herApprovalsUnread = "next-20-her-approvals-unread"
    case herAgent = "next-15-her-agent"
    case herAgentMemories = "next-15-her-agent-memories"
    case herCalendar = "next-15-her-calendar"
    case herCalendarIntro = "next-15-her-calendar-intro"
    case herCalendarUnread = "next-15-her-calendar-unread"
    case herPhotos = "next-15-her-photos"
    case herPhoneFolders = "next-15-her-phone-folders"
    case herPhoneFolder = "next-15-her-phone-folder"
    case herMacMessages = "next-15-her-mac-messages"
    case herMacFolders = "next-15-her-mac-folders"
    case herReminders = "next-15-her-reminders"
    case herPersonalization = "next-3-her-personalization"
    case herVoice = "next-3-her-voice"
    case herDataAndApps = "next-3-her-data"
    case herConnectAgent = "next-3-her-connect-agent"
    case herGmail = "next-3-her-gmail"
    case herApp = "next-3-her-app"
    case herYourData = "next-3-her-your-data"
    case herDevices = "next-3-her-devices"
    case herNotifications = "next-3-her-notifications"
    case herAllowances = "next-3-her-allowances"
    case herAllowancesEmpty = "next-3-her-allowances-empty"
    case herAllowance = "next-3-her-allowance"
    case memoryVersions = "next-4-memory-versions"
    case memoryTrash = "next-4-memory-trash"
    case memoryTidyUps = "next-13-memory-tidy-ups"
    case memoryBatch = "next-13-memory-batch"
    case memorySources = "next-22-memory-sources"
    case memoryFromFile = "next-22-memory-from-file"
    case memoryFromMail = "next-22-memory-from-mail"
    case memoryFile = "next-22-memory-file"
    case memoryRecheck = "next-22-memory-recheck"
    case herAbout = "next-6-her-about"
    case herAboutRecallPickSlow = "next-23-her-about-recall-pick-slow"
    case herAboutProcessorBusy = "next-23-her-about-processor-busy"
    case herAboutModelDown = "next-23-her-about-model-down"
    case herTimers = "next-9-timers"
    case herTimersEmpty = "next-9-timers-empty"
    case herTimersReminders = "next-9-timers-reminders"
    case herTimerRecurring = "next-9-timer-recurring"
    case herTimerReminder = "next-9-timer-reminder"
    case herTimerPaused = "next-9-timer-paused"
    case herTimerCondition = "next-9-timer-condition"
    case herTimersConditionDone = "next-9-timers-condition-done"
    case herNoTimers = "next-9-her-no-timers"
    case herMailbox = "next-20-mailbox"
    case herMailboxOff = "next-20-mailbox-off"
    case herMailboxReceived = "next-20-mailbox-received"
    case herMailboxEmpty = "next-20-mailbox-received-empty"
    case herMailboxForwarded = "next-20-mailbox-forwarded"
    case herMailboxStranger = "next-20-mailbox-stranger"
    case herMailboxSent = "next-20-mailbox-sent"
    case herMailboxLetterSent = "next-20-mailbox-letter-sent"
    case herMailboxSignature = "next-20-mailbox-signature"
    case herMailboxReceiveOnly = "next-20-mailbox-receive-only"
    case herMailboxAccounts = "next-20-mailbox-accounts"
    case herMailboxNoAccounts = "next-20-mailbox-accounts-empty"
    case herMailboxAccount = "next-20-mailbox-account"
    case herNoMailbox = "next-20-her-no-mailbox"
    case herPhone = "next-23-phone"
    case herPhoneOff = "next-23-phone-off"
    case herPhoneCalls = "next-23-phone-calls"
    case herPhoneCallsEmpty = "next-23-phone-calls-empty"
    case herPhoneCall = "next-23-phone-call"
    case herPhoneMessage = "next-23-phone-message"
    case herPhoneShops = "next-23-phone-shops"
    case herPhoneShopsEmpty = "next-23-phone-shops-empty"
    case herPhoneLimit = "next-23-phone-limit"
    case herNoPhone = "next-23-her-no-phone"
    case herName = "next-10-her-name"
    case herModel = "next-10-her-model"
    case herModelRefused = "next-10-her-model-refused"
    case herModelAutomatic = "next-22-her-model-automatic"
    case herModelRefusedList = "next-22-her-model-refused-list"
    case herModelJobs = "next-22-her-model-jobs"
    case herModelJobsUnexamined = "next-22-her-model-jobs-unexamined"
    case herModelJob = "next-22-her-model-job"
    case herTransfer = "next-10-her-transfer"
    case herExport = "next-20-her-export"
    case herExportReady = "next-20-her-export-ready"
    case herExportFailed = "next-20-her-export-failed"
    case herChatDays = "next-21-her-chat-days"
    case herChatDaysEmpty = "next-21-her-chat-days-empty"
    case herChatTrash = "next-21-her-chat-trash"
    case herChatTrashEmpty = "next-21-her-chat-trash-empty"
    case herChatTrashRealLength = "next-21-her-chat-trash-real-length"
    case herTrashedChat = "next-21-her-trashed-chat"
    case herDeleteAccount = "next-22-her-delete-account"
    case herImportPreview = "next-10-her-import-preview"
    case herServerStatus = "next-10-her-server-status"
    case herServerStatusModelDown = "next-10-her-server-status-model-down"
    case herDeveloper = "next-14-her-developer"
    case herNoDeveloper = "next-14-her-no-developer"
    case herDeveloperFailed = "next-14-her-developer-failed"
    case herDeveloperFirstText = "next-14-her-developer-ttft"
    case herDeveloperApp = "next-14-her-developer-app"
    case herDeveloperHang = "next-14-her-developer-hang"
    case herDeveloperMemory = "next-14-her-developer-memory"
    case herDeveloperMemoryClean = "next-14-her-developer-memory-clean"
    case herDeveloperRun = "next-14-her-developer-run"
    case herDeveloperStep = "next-14-her-developer-step"
    case herDeveloperStepMaterials = "next-14-her-developer-step-materials"
    case herDeveloperStepTools = "next-14-her-developer-step-tools"
    case herDeveloperStepToolsMerged = "next-14-her-developer-step-tools-merged"
    case herDeveloperCache = "next-14-her-developer-cache"
    case herDeveloperCacheClean = "next-14-her-developer-cache-clean"
    case herDeveloperMiss = "next-14-her-developer-miss"
    case herDeveloperMissCall = "next-14-her-developer-misscall"
    case herDeveloperMoney = "next-14-her-developer-money"
    case herDeveloperServer = "next-14-her-developer-server"
    case herChatApp = "next-20-her-chat-app"
    case herChatAppSetup = "next-20-her-chat-app-setup"
    case herOfferedApps = "next-20-her-offered-apps"
    case herAppClient = "next-20-her-app-client"
    case herAppUnheard = "next-28-her-app-unheard"
    case herDeveloperCalm = "next-14-her-developer-calm"
    case herDeveloperFirstTextFew = "next-14-her-developer-ttft-few"
    case herDeveloperRunSent = "next-14-her-developer-run-sent"
    case herDeveloperRuns = "next-14-her-developer-runs"
    case herDeveloperProactive = "next-14-her-developer-proactive"
    case herDeveloperErrands = "next-14-her-developer-errands"
    case herDeveloperJobs = "next-14-her-developer-jobs"
    case herDeveloperRecall = "next-14-her-developer-recall"
    case herDeveloperChanges = "next-14-her-developer-changes"
    case herDeveloperToolError = "next-14-her-developer-toolerror"
    case herDeveloperToolErrorNone = "next-14-her-developer-toolerror-none"
    case herAppearance = "next-14-her-appearance"
    case herBubbleColor = "next-14-her-bubble-color"
    case herFiles = "next-15-her-files"
    case herProjects = "next-19-projects"
    case herWithProjects = "next-19-her-with-projects"
    case herProjectDone = "next-19-project-done"
    case herProjectLacking = "next-19-project-lacking"
    case herProjectWorking = "next-19-project-working"
    case herProjectOutput = "next-19-project-output"
    case herProjectChanges = "next-19-project-changes"
    case herProjectLines = "next-19-project-lines"
    case herProjectLineAsking = "next-19-project-line-asking"
    case herProjectLineReady = "next-19-project-line-ready"
    case herProjectPlan = "next-19-project-plan"
    case herProjectPlanEmpty = "next-19-project-plan-empty"
    case herFilesPhotos = "next-15-her-files-photos"
    case herFilesWorking = "next-15-her-files-working"
    case herFileInfo = "next-15-her-file-info"
    case vaultPayments = "next-23-vault-payments"
    case vaultNoPayments = "next-23-vault-no-payments"
    case vaultFiles = "next-31-vault-files"
    case vaultNoFiles = "next-31-vault-no-files"
    case herDoneActions = "next-16-done-actions"
    case herDoneActionsEmpty = "next-16-done-actions-empty"
    case herDoneActionUndo = "next-16-done-action-undo"
    case herDoneActionTry = "next-16-done-action-try"
    case herDoneActionSent = "next-16-done-action-sent"
    case herDoneActionChanged = "next-16-done-action-changed"
    case herDoneActionBatch = "next-16-done-action-batch"
    case herDoneActionMemory = "next-16-done-action-memory"
    case herDoneActionFile = "next-18-done-action-file"
    case herOwed = "next-21-her-owed"
    case herOwedReady = "next-21-her-owed-ready"
    case herOwedThing = "next-21-her-owed-thing"
    case herOwedThingReady = "next-21-her-owed-thing-ready"
    case herOwedPast = "next-21-her-owed-past"
    case herWithOwed = "next-21-her-with-owed"
    case herOwedWaiting = "next-30-her-owed-waiting"
    case herServerStatusMemoryStopped = "next-17-her-server-status-memory-stopped"
    case herMemoryBackground = "next-17-memory-background"
    case herMemoryBackgroundBacklog = "next-17-memory-background-backlog"
    case herMemoryBackgroundRetry = "next-17-memory-background-retry"
    case herMemoryBackgroundStopped = "next-17-memory-background-stopped"
    case herFileVersions = "next-18-her-file-versions"
    case herFileChanges = "next-18-her-file-changes"
    case herFileChangesImage = "next-18-her-file-changes-image"
    case herFileChangesTooLarge = "next-18-her-file-changes-too-large"
    case herSkills = "next-20-her-skills"
    case herSkill = "next-20-her-skill"
    case herSkillBundled = "next-20-her-skill-bundled"
    case herSkillVersions = "next-20-her-skill-versions"
    case herSkillChanges = "next-20-her-skill-changes"
    case herSkillTrial = "next-22-her-skill-trial"
    case herSkillTrialWork = "next-22-her-skill-trial-work"
    case herSkillImport = "next-23-her-skill-import"
    case herSkillPackage = "next-23-her-skill-package"
    case herSoul = "next-26-her-soul"
    case herSoulTooLong = "next-26-her-soul-too-long"
    case herSoulProposal = "next-26-her-soul-proposal"
    case herSoulVersions = "next-26-her-soul-versions"
    case herSoulVersion = "next-26-her-soul-version"
}

public enum ManageDemoHealth: Sendable {
    case normal
    case modelDown
    case recallPickSlow
    case processorBusy
}

enum ManageDemoMemories: Sendable {
    case everyTopicButRules(Int)
    case oneTopic(Int)
    case noneAndPaused

    static let benchTopic = "other"
}

public enum ManageDemoMemoryBackground: Sendable {
    case normal
    case backlog
    case retry
    case stopped
}

public struct ManageDemoView: View {
    let screen: ManageDemoScreen
    let senses: HerSenses?
    let opening: SenseItem?
    private let opened: DemoOpened?
    var doing = HerNow { .working }
    var deeper: HerOpening? = nil

    private struct DemoOpened {
        let opening: HerOpening?
        let work: HerWork
        let actions: DeviceActionsModel
        let day: DemoDay
        let close: () -> Void
    }

    public init(_ screen: ManageDemoScreen, senses: HerSenses?) {
        self.screen = screen
        self.senses = senses
        opening = nil
        opened = nil
    }

    init(_ screen: ManageDemoScreen, doing: HerNow) {
        self.init(screen, senses: nil)
        self.doing = doing
    }

    init(_ screen: ManageDemoScreen, deeper: HerOpening?) {
        self.init(screen, senses: nil)
        self.deeper = deeper
    }

    public init(senses: HerSenses, opening: SenseItem?) {
        screen = .herDataAndApps
        self.senses = senses
        self.opening = opening
        opened = nil
    }

    public init(opening: HerOpening?, work: HerWork, actions: DeviceActionsModel, day: DemoDay = .full, close: @escaping () -> Void = {}) {
        screen = .her
        senses = nil
        self.opening = nil
        opened = DemoOpened(opening: opening, work: work, actions: actions, day: day, close: close)
    }

    public var body: some View {
        switch screen {
        case .memory:
            NavigationStack { MemoryRootView(store: ManageDemo.memoryStore()) }
        case .memoryWithoutRules:
            NavigationStack { MemoryRootView(store: MemoryStore(gateway: ManageDemo.gateway(memories: .everyTopicButRules(5)))) }
        case .memoryTopic:
            NavigationStack { MemoryTopicPage(store: ManageDemo.memoryStore(), category: "preference") }
        case .memoryPaused:
            NavigationStack { MemoryRootView(store: MemoryStore(gateway: ManageDemo.gateway(memories: .noneAndPaused))) }
        case .memoryDetail:
            NavigationStack { MemoryRootView(store: ManageDemo.memoryStore(), opening: .memory("m8")) }
        case .memoryEdit:
            NavigationStack { MemoryRootView(store: ManageDemo.memoryStore(), opening: .edit("m5")) }
        case .deviceAbilities:
            her([.devices, .device(ManageDemo.phoneId)])
        case .her:
            if let opened {
                her([], owed: opened.day.owed, timers: opened.day.timers, doneActions: opened.day.doneActions, fileStore: ManageDemo.latestFileStore(), work: opened.work, doing: doing, actions: opened.actions, opening: opened.opening, close: opened.close)
            } else {
                her([], owed: OwedStore(items: []), fileStore: ManageDemo.latestFileStore(), doing: doing)
            }
        case .herSettings:
            her([.settings])
        case .herApprovals:
            her([.approvals])
        case .herWaiting:
            her([.approvals], agents: AgentsStore(gateway: WaitingDemo.gateway), actions: WaitingDemo.actions())
        case .herApprovalFromPush:
            her([], opening: HerOpening(.approvals(approvalId: DeviceActionsDemo.pending[1].id)))
        case .herApprovalsOffline:
            her([.approvals], actions: .demo(offline: true))
        case .herApprovalsRefused:
            her([.approvals], actions: .demo(refused: true))
        case .herApprovalsUnread:
            her([.approvals], actions: WaitingDemo.unreadable())
        case .herAgent:
            her([.dataAndApps, .agent(WaitingDemo.agentId)], agents: AgentsStore(gateway: WaitingDemo.gateway), actions: WaitingDemo.actions())
        case .herAgentMemories:
            her([.dataAndApps, .agent(WaitingDemo.agentId), .agentMemories(WaitingDemo.agentId)], agents: AgentsStore(gateway: WaitingDemo.gateway), actions: WaitingDemo.actions())
        case .herCalendar, .herCalendarIntro:
            her([.dataAndApps, .sense(.calendar)], actions: .demo(calendarAllowed: true))
                .task { await senses?.refresh() }
        case .herCalendarUnread:
            her([.dataAndApps, .sense(.calendar)], actions: .demo(calendarAllowed: true, abilitiesRead: false))
                .task { await senses?.refresh() }
        case .herPhotos:
            her([.dataAndApps, .sense(.photos)])
                .task { await senses?.refresh() }
        case .herPhoneFolders:
            her([.dataAndApps, .phoneFolders])
        case .herMacMessages:
            her([.dataAndApps, .macMessages])
        case .herMacFolders:
            her([.dataAndApps, .macFolders])
        case .herPhoneFolder:
            her([.dataAndApps, .phoneFolders, .phoneFolder("demo-icloud")])
        case .herReminders:
            her([.dataAndApps, .permission("reminders")])
        case .herPersonalization:
            her([.personalization], personal: true)
        case .herVoice:
            her([.voice])
        case .herDataAndApps:
            her([.dataAndApps] + (opening.map { [.sense($0)] } ?? []))
        case .herConnectAgent:
            her([.dataAndApps, .connectAgent])
        case .herGmail:
            her([.dataAndApps, .gmail])
        case .herApp:
            her([.dataAndApps, .app("github")])
        case .herChatApp:
            her([.dataAndApps, .chatApp(ChatAppsStore.demoName)], chatApps: .demoConnected())
        case .herOfferedApps:
            her([.dataAndApps, .addApp])
        case .herAppClient:
            her([.dataAndApps, .addApp, .appClient(ConnectionsDemo.client)])
        case .herAppUnheard:
            her([.dataAndApps, .addApp]).connectionProblem(.constant(.unheard), title: "Notion")
        case .herChatAppSetup:
            her([.dataAndApps, .chatApp(ChatAppsStore.demoName)])
        case .herYourData:
            her([.yourData])
        case .herDevices:
            her([.devices])
        case .herNotifications:
            her([.notifications])
        case .herAllowances:
            her([.allowances])
        case .herAbout:
            her([.about])
        case .herAboutRecallPickSlow:
            her([.about], health: .recallPickSlow)
        case .herAboutProcessorBusy:
            her([.about], health: .processorBusy)
        case .herAboutModelDown:
            her([.about], health: .modelDown)
        case .herAllowancesEmpty:
            her([.allowances], allowances: false)
        case .herAllowance:
            her([.allowances, .allowance("allowance:a3")])
        case .memoryVersions:
            NavigationStack { MemoryRootView(store: ManageDemo.memoryStore(), opening: .memory("m5")) }
        case .memoryTrash:
            NavigationStack {
                MemoryTrashPage(store: ManageDemo.loadedMemoryStore()) {}
            }
        case .memoryTidyUps:
            NavigationStack { MemoryRootView(store: ManageDemo.memoryStore(batches: true)) }
        case .memoryBatch:
            NavigationStack { MemoryRootView(store: ManageDemo.memoryStore(batches: true), opening: .batch(["cascade:demo"])) }
        case .memorySources:
            NavigationStack { MemoryRootView(store: ManageDemo.memoryStore(sources: true)) }
        case .memoryFromFile:
            NavigationStack { MemoryRootView(store: ManageDemo.memoryStore(sources: true), opening: .memory("s2")) }
        case .memoryFromMail:
            NavigationStack { MemoryRootView(store: ManageDemo.memoryStore(sources: true), opening: .memory("s4")) }
        case .memoryFile:
            NavigationStack { MemoryRootView(store: ManageDemo.memoryStore(sources: true), opening: .batch([ManageDemo.memoryFileBatch])) }
        case .memoryRecheck:
            NavigationStack { MemoryRootView(store: ManageDemo.memoryStore(sources: true), opening: .batch(["recheck:demo"])) }
        case .herTimers:
            her([.ahead])
        case .herTimersEmpty:
            her([.ahead], timers: .demo([]))
        case .herTimersReminders:
            her([.ahead], timers: .demo(TimersStore.demoTimers().filter { $0.kind == .reminder }))
        case .herTimerRecurring:
            her([.ahead, .timer(TimersStore.demoNewsId)])
        case .herTimerReminder:
            her([.ahead, .timer(TimersStore.demoRentId)])
        case .herTimerPaused:
            her([.ahead, .timer(TimersStore.demoTanakaId)])
        case .herTimerCondition:
            her([.ahead, .timer(TimersStore.demoFareId)])
        case .herTimersConditionDone:
            her([.ahead], timers: .demo(TimersStore.demoTimers().filter { $0.kind == .condition && !$0.isShown }))
        case .herNoTimers:
            her([], timers: TimersStore(timers: nil))
        case .herPhone:
            her([.phone])
        case .herPhoneOff:
            her([], phone: .demo(paused: true))
        case .herPhoneCalls:
            her([.phone, .phoneCalls])
        case .herPhoneCallsEmpty:
            her([.phone, .phoneCalls], phone: .demo(calls: []))
        case .herPhoneCall:
            her([.phone, .phoneCalls, .phoneCall(PhoneStore.demoBookedId)])
        case .herPhoneMessage:
            her([.phone, .phoneCalls, .phoneCall(PhoneStore.demoMessageId)])
        case .herPhoneShops:
            her([.phone, .phoneShops])
        case .herPhoneShopsEmpty:
            her([.phone, .phoneShops], phone: .demo(refusing: false))
        case .herPhoneLimit:
            her([.phone, .phoneLimit])
        case .herNoPhone:
            her([], phone: PhoneStore(gateway: ManageDemo.gateway()))
        case .herMailbox:
            her([.mailbox])
        case .herMailboxOff:
            her([], mailbox: .demo(paused: true))
        case .herMailboxReceived:
            her([.mailbox, .mailboxReceived])
        case .herMailboxEmpty:
            her([.mailbox, .mailboxReceived], mailbox: .demo(letters: []))
        case .herMailboxForwarded:
            her([.mailbox, .mailboxReceived, .mailboxLetter(MailboxStore.demoForwardedId)])
        case .herMailboxStranger:
            her([.mailbox, .mailboxReceived, .mailboxLetter(MailboxStore.demoStrangerId)])
        case .herMailboxSent:
            her([.mailbox, .mailboxSent])
        case .herMailboxLetterSent:
            her([.mailbox, .mailboxSent, .mailboxLetter(MailboxStore.demoSentId)])
        case .herMailboxSignature:
            her([.mailbox, .mailboxSignature])
        case .herMailboxReceiveOnly:
            her([.mailbox], mailbox: .demo(sends: false))
        case .herMailboxAccounts:
            her([.mailbox, .mailboxAccounts])
        case .herMailboxNoAccounts:
            her([.mailbox, .mailboxAccounts], mailbox: .demo(accounts: []))
        case .herMailboxAccount:
            her([.mailbox, .mailboxAccounts, .mailboxAccount(MailboxStore.demoAccountAddress)])
        case .herNoMailbox:
            her([], mailbox: MailboxStore(gateway: ManageGateway(transport: NoTransport())))
        case .herName:
            her([.personalization, .name], personal: true)
        case .herModel:
            her([.personalization, .model], personal: true)
        case .herModelRefused:
            her([.personalization, .model], personal: true, modelsRefused: true)
        case .herModelAutomatic:
            her([.personalization, .model], store: ManageDemo.personalStore(jobs: ManageDemo.unexaminedJobs))
        case .herModelRefusedList:
            her([.personalization, .model, .refusedModels], personal: true, modelsRefused: true)
        case .herModelJobs:
            her([.personalization, .model, .modelJobs], store: ManageDemo.personalStore(jobs: ManageDemo.examinedJobs))
        case .herModelJobsUnexamined:
            her([.personalization, .model, .modelJobs], store: ManageDemo.personalStore(jobs: ManageDemo.unexaminedJobs))
        case .herModelJob:
            her([.personalization, .model, .modelJobs, .modelJob("thread-title")], store: ManageDemo.personalStore(jobs: ManageDemo.examinedJobs))
        case .herTransfer:
            her([.yourData, .importData])
        case .herExport:
            her([.yourData, .exportData])
        case .herExportReady:
            her([.yourData, .exportData], dataExport: .ready)
        case .herExportFailed:
            her([.yourData, .exportData], dataExport: .failed)
        case .herChatDays:
            her([.yourData, .chatDays])
        case .herChatDaysEmpty:
            her([.yourData, .chatDays], chatDeletions: ManageDemoChatDeletions(trash: []))
        case .herChatTrash:
            her([.yourData, .chatTrash])
        case .herChatTrashRealLength:
            her([.yourData, .chatTrash], chatDeletions: .realLength())
        case .herChatTrashEmpty:
            her([.yourData, .chatTrash], chatDeletions: ManageDemoChatDeletions(trash: []))
        case .herTrashedChat:
            her([.yourData, .chatTrash, .trashedChat(ManageDemoChatDeletions.newest())])
        case .herDeleteAccount:
            her([.yourData, .deleteAccount])
        case .herImportPreview:
            her([.yourData, .importData, .importPreview], memoryImport: ManageDemo.previewedImport())
        case .herServerStatus:
            her([.developer, .serverStatus], tidyUps: true)
        case .herServerStatusModelDown:
            her([.developer, .serverStatus], health: .modelDown)
        case .herServerStatusMemoryStopped:
            her([.developer, .serverStatus], memoryBackground: .stopped)
        case .herMemoryBackground:
            her([.developer, .serverStatus, .memoryBackground])
        case .herMemoryBackgroundBacklog:
            her([.developer, .serverStatus, .memoryBackground], memoryBackground: .backlog)
        case .herMemoryBackgroundRetry:
            her([.developer, .serverStatus, .memoryBackground], memoryBackground: .retry)
        case .herMemoryBackgroundStopped:
            her([.developer, .serverStatus, .memoryBackground], memoryBackground: .stopped)
        case .herDeveloper:
            her([.developer])
        case .herNoDeveloper:
            her([], developer: false)
        case .herDeveloperFailed:
            her([.developer, .developerScreen(DeveloperRoute(screen: "failed"))])
        case .herDeveloperFirstText:
            her([.developer, .developerScreen(DeveloperRoute(screen: "ttft"))])
        case .herDeveloperApp:
            her([.developer, .developerScreen(DeveloperRoute(screen: "app"))])
        case .herDeveloperHang:
            her([.developer, .developerScreen(DeveloperRoute(screen: "hang", target: "h1"))])
        case .herDeveloperMemory:
            her([.developer, .developerScreen(DeveloperRoute(screen: "memory"))])
        case .herDeveloperMemoryClean:
            her([.developer, .developerScreen(DeveloperRoute(screen: "memory"))], skippedMessages: false)
        case .herDeveloperRun:
            her([.developer, .developerScreen(DeveloperRoute(screen: "runs", target: "all")), .developerScreen(DeveloperRoute(screen: "run", target: "run:weather"))])
        case .herDeveloperStep:
            her([.developer, .developerScreen(DeveloperRoute(screen: "run", target: "run:weather")), .developerScreen(DeveloperRoute(screen: "step", target: "run:weather|3"))])
        case .herDeveloperStepMaterials:
            her([.developer, .developerScreen(DeveloperRoute(screen: "run", target: "run:weather")), .developerScreen(DeveloperRoute(screen: "step", target: "run:weather|3"))])
                .environment(\.developerContextOpen, ["以前的对话", "以前各轮附的资料"])
        case .herDeveloperStepTools:
            her([.developer, .developerScreen(DeveloperRoute(screen: "step", target: "run:tools-appended|5"))])
                .environment(\.developerContextOpen, ["工具定义", "可按需加载 10 个"])
        case .herDeveloperStepToolsMerged:
            her([.developer, .developerScreen(DeveloperRoute(screen: "step", target: "run:tools-merged|5"))])
                .environment(\.developerContextOpen, ["工具定义"])
        case .herDeveloperCache:
            her([.developer, .developerScreen(DeveloperRoute(screen: "cache"))])
        case .herDeveloperCacheClean:
            her([.developer, .developerScreen(DeveloperRoute(screen: "cache", target: "clean"))])
        case .herDeveloperMiss:
            her([.developer, .developerScreen(DeveloperRoute(screen: "cache")), .developerScreen(DeveloperRoute(screen: "miss", target: "expired"))])
        case .herDeveloperMissCall:
            her([.developer, .developerScreen(DeveloperRoute(screen: "miss", target: "expired")), .developerScreen(DeveloperRoute(screen: "misscall", target: "run:second|b1|run:first|a1"))])
        case .herDeveloperMoney:
            her([.developer, .developerScreen(DeveloperRoute(screen: "money"))])
        case .herDeveloperServer:
            her([.developer, .developerScreen(DeveloperRoute(screen: "server"))])
        case .herDeveloperCalm:
            her([.developer], developerMood: .calm)
        case .herDeveloperFirstTextFew:
            her([.developer, .developerScreen(DeveloperRoute(screen: "ttft"))], developerMood: .calm)
        case .herDeveloperRunSent:
            her([.developer, .developerScreen(DeveloperRoute(screen: "run", target: "run:weather|sent"))])
        case .herDeveloperRuns:
            her([.developer, .developerScreen(DeveloperRoute(screen: "runs"))])
        case .herDeveloperProactive:
            her([.developer, .developerScreen(DeveloperRoute(screen: "proactive"))])
        case .herDeveloperErrands:
            her([.developer, .developerScreen(DeveloperRoute(screen: "errands"))])
        case .herDeveloperJobs:
            her([.developer, .developerScreen(DeveloperRoute(screen: "jobs"))])
        case .herDeveloperRecall:
            her([.developer, .developerScreen(DeveloperRoute(screen: "recall"))])
        case .herDeveloperChanges:
            her([.developer, .developerScreen(DeveloperRoute(screen: "changes"))])
        case .herDeveloperToolError:
            her([.developer, .developerScreen(DeveloperRoute(screen: "failed")), .developerScreen(DeveloperRoute(screen: "toolerror", target: "not_dispatched|TOOL_REJECTED_BEFORE_RUN"))])
        case .herDeveloperToolErrorNone:
            her([.developer, .developerScreen(DeveloperRoute(screen: "failed")), .developerScreen(DeveloperRoute(screen: "toolerror", target: "failed|NOPE"))])
        case .herAppearance:
            her([.personalization, .appearance], personal: true)
        case .herBubbleColor:
            her([.personalization, .bubbleColor], personal: true)
        case .herFiles:
            her([.files], fileStore: ManageDemo.latestFileStore())
        case .herFilesPhotos:
            her([.files], fileStore: ManageDemo.latestFileStore(showing: .photos))
        case .herFilesWorking:
            her([.files], fileStore: ManageDemo.latestFileStore(showing: .working))
        case .herFileInfo:
            NavigationStack { FileInfoPage(store: ManageDemo.latestFileStore(), file: ManageDemo.latestFiles()[0]) }
                .environment(\.findsFileInChat) { _ in {} }
        case .vaultPayments:
            VaultPaymentsDemo(payments: .demo(DoneActionsStore.demoPayments()))
        case .vaultNoPayments:
            VaultPaymentsDemo(payments: .demo([]))
        case .vaultFiles:
            VaultFilesDemo(payments: .demo([]), settings: ManageDemo.settingsStore(), withFile: true)
        case .vaultNoFiles:
            VaultFilesDemo(payments: .demo([]), settings: ManageDemo.settingsStore(), withFile: false)
        case .herProjects:
            her([.projects], projects: ProjectsDemo.store())
        case .herWithProjects:
            her([], projects: ProjectsDemo.store())
        case .herProjectDone:
            her([.projects, .project(ProjectsDemo.done)], projects: ProjectsDemo.store())
        case .herProjectLacking:
            her([.projects, .project(ProjectsDemo.lacking)], projects: ProjectsDemo.store())
        case .herProjectWorking:
            her([.projects, .project(ProjectsDemo.working)], projects: ProjectsDemo.store())
        case .herProjectLines:
            her([.projects, .project(ProjectsDemo.several)], projects: ProjectsDemo.store())
        case .herProjectLineAsking:
            NavigationStack { ProjectsDemo.linePage(ProjectsDemo.askingLine) }
        case .herProjectLineReady:
            NavigationStack { ProjectsDemo.linePage(ProjectsDemo.readyLine) }
        case .herProjectPlan:
            NavigationStack { ProjectsDemo.planPage(ProjectsDemo.led) }
        case .herProjectPlanEmpty:
            NavigationStack { ProjectsDemo.planPage(ProjectsDemo.planning) }
        case .herProjectOutput:
            NavigationStack { ProjectsDemo.outputPage() }
        case .herProjectChanges:
            NavigationStack { ProjectsDemo.changesPage() }
        case .herDoneActions:
            her([.past(.changes)], fileStore: FileChangesDemo.store())
        case .herDoneActionsEmpty:
            her([.past(.changes)], doneActions: .demo([]))
        case .herDoneActionUndo:
            her([.past(.changes), .doneAction(DoneActionsStore.demoReminderId)])
        case .herDoneActionTry:
            her([.past(.changes), .doneAction(DoneActionsStore.demoIssueId)])
        case .herDoneActionSent:
            her([.past(.changes), .doneAction(DoneActionsStore.demoMailId)])
        case .herDoneActionChanged:
            her([.past(.changes), .doneAction(DoneActionsStore.demoMemoryCreateId)])
        case .herDoneActionBatch:
            her([.past(.changes), .doneActionBatch(DoneActionsStore.demoTidyRunId)])
        case .herDoneActionMemory:
            her([.past(.changes), .doneAction(DoneActionsStore.demoMemoryUpdateId)])
        case .herSkills:
            her([.skills], opening: deeper)
        case .herSkill:
            her([.skills, .skill(SkillShelf.expenseName)])
        case .herSkillBundled:
            her([.skills, .skill(SkillShelf.documentsName)])
        case .herSkillVersions:
            her([.skills, .skill(SkillShelf.expenseName), .skillVersions(SkillShelf.expenseName)])
        case .herSkillChanges:
            her([.skills, .skill(SkillShelf.expenseName), .skillVersion(SkillShelf.expenseName, 2)])
        case .herSkillTrial:
            her([.skills, .skill(SkillShelf.expenseName), .skillTrial(SkillShelf.expenseName)])
        case .herSkillTrialWork:
            her([.skills, .skill(SkillShelf.expenseName), .skillTrial(SkillShelf.expenseName), .skillTrialWork(SkillShelf.expenseName)])
        case .herSkillImport:
            her([.skills, .skillImport])
        case .herSkillPackage:
            her([.skills, .skill(SkillShelf.notesName), .skillPackage(SkillShelf.notesName)], skills: .demoInstalled())
        case .herSoul:
            her([.soul])
        case .herSoulTooLong:
            her([.soul], soul: .tooLong())
        case .herSoulProposal:
            her([.soul], actions: .demoSoul(), soul: .demo(proposing: true))
        case .herSoulVersions:
            her([.soul, .soulVersions])
        case .herSoulVersion:
            her([.soul, .soulVersions, .soulVersion(1)])
        case .herDoneActionFile:
            her([.past(.changes), .doneActionFile(DoneActionsStore.demoFileId)], fileStore: FileChangesDemo.store())
        case .herOwed:
            her([.ahead], owed: .demo(), timers: .demo([]))
        case .herOwedReady:
            her([.ahead], owed: .demo(ready: true), timers: .demo([]))
        case .herOwedThing:
            her([.ahead, .owedThing(OwedStore.demoDinnerId)], owed: .demo())
        case .herOwedThingReady:
            her([.ahead, .owedThing(OwedStore.demoDinnerId)], owed: .demo(ready: true))
        case .herOwedPast:
            her([.past(.matters), .owedPast], owed: .demo())
        case .herOwedWaiting:
            her([.ahead], owed: .demoWaiting(), timers: .demo([]))
        case .herWithOwed:
            her([], owed: .demo(ready: true), opening: HerOpening(.tasks))
        case .herFileVersions:
            NavigationStack { FileVersionsPage(store: FileChangesDemo.store(), file: FileChangesDemo.gardenV3) }
        case .herFileChanges:
            NavigationStack { FileChangesPage(store: FileChangesDemo.store(), file: FileChangesDemo.gardenV3, base: nil, offersScope: true) }
        case .herFileChangesImage:
            NavigationStack { FileChangesPage(store: FileChangesDemo.store(), file: FileChangesDemo.coverV2, base: nil, offersScope: false) }
        case .herFileChangesTooLarge:
            NavigationStack { FileChangesPage(store: FileChangesDemo.store(), file: FileChangesDemo.logV2, base: nil, offersScope: false) }
        }
    }

    private func her(_ path: [HerPage.Page], allowances: Bool = true, owed: OwedStore = OwedStore(items: []), tidyUps: Bool = false, timers: TimersStore = .demo(), mailbox: MailboxStore = .demo(), phone: PhoneStore = .demo(), doneActions: DoneActionsStore = .demo(), memoryImport: MemoryImportStore? = nil, personal: Bool = false, developer: Bool = true, fileStore: OwnerFilesStore? = nil, projects: ProjectsStore? = nil, health: ManageDemoHealth = .normal, developerMood: DeveloperDemo.Mood = .busy, skippedMessages: Bool = true, memoryBackground: ManageDemoMemoryBackground = .normal, modelsRefused: Bool = false, dataExport: ManageDemoDataExport = .none, chatDeletions: ManageDemoChatDeletions = ManageDemoChatDeletions(), chatApps: ChatAppsStore = .demoNotConnected(), store: PersonalStore? = nil, work: HerWork? = nil, doing: HerNow = .quiet, agents: AgentsStore? = nil, actions: DeviceActionsModel = .demo(), opening: HerOpening? = nil, soul: SoulShelf = .demo(), skills: SkillShelf = .demo(), close: @escaping () -> Void = {}) -> some View {
        let gateway = ManageDemo.gateway(developer: developer, health: health, developerMood: developerMood, skippedMessages: skippedMessages, memoryBackground: memoryBackground, dataExport: dataExport, chatDeletions: chatDeletions)
        return KeptDemoActions(actions) { kept in
            HerPage(
                workspace: HerWorkspace(
                    settings: ManageDemo.settingsStore(),
                    memory: ManageDemo.memoryStore(allowances: allowances, batches: tidyUps),
                    soul: SoulStore(shelf: soul),
                    skills: SkillsStore(shelf: skills),
                    quietHours: QuietHoursStore(gateway: ManageDemo.gateway()),
                    gateway: gateway,
                    timers: timers,
                    mailbox: mailbox,
                    phone: phone,
                    doneActions: doneActions,
                    owed: owed,
                    connections: ConnectionsDemo.store(),
                    chatApps: chatApps,
                    agents: agents ?? ConnectionsDemo.agents(),
                    gmail: ConnectionsDemo.gmail(),
                    personal: store ?? (personal ? ManageDemo.personalStore(refused: modelsRefused) : nil),
                    macSources: .demo(),
                    files: fileStore ?? OwnerFilesStore(files: []),
                    projects: projects,
                    memoryImport: memoryImport,
                    accountCloser: DemoAccountCloser()
                ),
                doors: HerDoors(
                    actions: kept,
                    phoneFolders: DemoPhoneFolders.store,
                    listening: DemoListening.shared,
                    senses: senses,
                    talk: { _ in },
                    openChat: close,
                    removedThisDevice: {},
                    accountClosed: { _ in },
                    unsentMessages: { 0 },
                    opening: opening,
                    work: work,
                    messageOpener: { _, _ in {} }
                ),
                doing: doing,
                path: opening?.pages ?? path,
                close: close
            )
        }
    }
}

private struct KeptDemoActions<Page: View>: View {
    @State private var actions: DeviceActionsModel
    private let page: @MainActor (DeviceActionsModel) -> Page

    init(_ actions: DeviceActionsModel, @ViewBuilder page: @escaping @MainActor (DeviceActionsModel) -> Page) {
        _actions = State(initialValue: actions)
        self.page = page
    }

    var body: some View {
        page(actions)
    }
}

@MainActor
extension ChatAppsStore {
    static let demoName = "line"

    private static func demo(_ status: String, openUrl: String? = nil, messagesLeft: Int? = nil) -> ChatAppsStore {
        ChatAppsStore(
            apps: [ChatApp(name: demoName, title: "LINE", status: status)],
            details: [ChatAppDetail(
                name: demoName,
                title: "LINE",
                status: status,
                fields: [
                    .init(name: "channelId", title: "Channel ID", secret: false),
                    .init(name: "channelSecret", title: "Channel secret", secret: true),
                ],
                setupUrl: "https://entry.line.biz/form/entry/unverified",
                openUrl: openUrl,
                receiving: openUrl == nil ? nil : true,
                messagesLeft: messagesLeft
            )]
        )
    }

    static func demoNotConnected() -> ChatAppsStore { demo("not_connected") }

    static func demoConnected() -> ChatAppsStore {
        demo("connected", openUrl: "https://line.me/R/oaMessage/%40himawari/", messagesLeft: 200)
    }
}

@MainActor
public enum ManageBench {
    public static func memoryPage(count: Int) -> some View {
        NavigationStack { MemoryTopicPage(store: MemoryStore(gateway: ManageDemo.gateway(memories: .oneTopic(count))), category: ManageDemoMemories.benchTopic) }
    }

    public static func modelPage(count: Int) -> some View {
        NavigationStack { ModelPage(store: benchModelStore(count: count)) }
    }

    private static func benchModelStore(count: Int) -> PersonalStore {
        let options = (0..<count).map { index in
            ChatModel(
                ref: "bench-\(index)", name: "Bench Model \(index) Flash", provider: "magpie", thinkingLevels: ["off", "high"],
                price: .init(input: 0.15, output: 0.6)
            )
        }
        return PersonalStore(
            gateway: ManageDemo.gateway(),
            preferences: OwnerPreferences(name: "Andy", modelRef: "bench-0", thinkingLevel: "high", revision: 1),
            models: ChatModels(defaultRef: "bench-0", options: options)
        )
    }

    public static func herPage(busy: @escaping @MainActor @Sendable () -> Int) -> some View {
        ManageDemoView(.her, doing: HerNow { busy().isMultiple(of: 2) ? .thinking : .working })
    }

    public static let deeperPage = HerOpening(.skill(SkillShelf.expenseName))

    public static func stackedPages(deeper: @escaping @MainActor () -> HerOpening?) -> some View {
        StackedDemoPages(deeper: deeper)
    }
}

private struct StackedDemoPages: View {
    let deeper: @MainActor () -> HerOpening?

    var body: some View {
        ManageDemoView(.herSkills, deeper: deeper())
    }
}

@MainActor
final class DemoListening: HerListening {
    static let shared = DemoListening()
    let hasVoiceprint = true
    let voiceprintIsOld = false
    let isListening = false
    let standby: (any HerStandby)? = DemoStandby()
    func deleteVoiceprint() {}
    func stop() {}
}

@MainActor
@Observable
final class DemoStandby: HerStandby {
    private(set) var isOn = false
    func turn(on: Bool) { isOn = on }
    func reading(_ scene: StandbyScene) -> StandbyRecord.Reading { scene == .pocket ? .notReliable : .notYet }
}

extension OwedStore {
    static let demoDinnerId = "owed-dinner"

    static func demo(ready: Bool = false) -> OwedStore {
        OwedStore(items: demoItems(ready: ready))
    }

    static func demoWaiting(ready: Bool = false, now: Date = Date()) -> OwedStore {
        let until = Calendar.current.startOfDay(for: now).addingTimeInterval(33 * 3_600)
        return OwedStore(items: demoItems(ready: ready), waits: [
            ToolWait(itemId: "wait-news", what: "今天的新闻，还没查到", tool: "联网搜索", until: until),
        ])
    }

    static func demoItems(ready: Bool, now: Date = Date()) -> [OwedThing] {
        func ago(_ days: Double) -> Date { now.addingTimeInterval(-days * 86_400) }
        func said(_ id: String, _ text: String, _ days: Double) -> OwedThing.Request {
            OwedThing.Request(messageId: id, threadId: "thread-main", saidAt: ago(days), text: text)
        }
        let options = try? JSONDecoder().decode(MessageOptions.self, from: Data(#"{"setId":"set-dinner","items":[{"optionId":"call","label":"打电话订位","state":"open"}]}"#.utf8))
        let question = options.map { OwedThing.Question(threadId: "thread-main", messageId: "m-ask", optionId: "call", options: $0) }
        return [
            OwedThing(itemId: demoDinnerId, status: ready ? .asked : .owed, what: "那家店只接电话，帮我订位", missing: "打电话", progress: "店名、电话和你要的时间都查好了，只差打过去", requests: [said("m1", "那家店只接电话，帮我订位", 60), said("m9", "那家店订上了吗", 40)], question: ready ? question : nil, createdAt: ago(60), updatedAt: ago(ready ? 0.01 : 40)),
            OwedThing(itemId: "owed-newsletter", status: .owed, what: "用你自己的邮箱订阅那份周报", missing: "自己的邮箱", progress: "订阅页打开了，填到邮箱这一栏", requests: [said("m3", "你用自己的邮箱订一份吧", 20)], createdAt: ago(20), updatedAt: ago(20)),
            OwedThing(itemId: "owed-concert", status: .outdated, what: "抢那场演唱会的票", missing: "打电话", progress: "只查到要打电话预约", note: "演唱会已经过了", requests: [said("m4", "帮我打电话抢票", 90)], createdAt: ago(90), updatedAt: ago(10)),
        ]
    }
}

extension DoneActionsStore {
    static let demoCalendarId = "action-calendar"
    static let demoIssueId = "action-issue"
    static let demoMailId = "action-mail"
    static let demoMemoryCreateId = "action-memory-create"
    static let demoTidyRunId = "run-tidy"
    static let demoMemoryLaterId = "action-memory-later"
    static let demoMemoryUpdateId = "action-memory-update"
    static let demoFileId = "action-file"
    static let demoReminderId = "action-call"

    static func demo(_ entries: [DoneAction] = demoEntries()) -> DoneActionsStore {
        let snapshot = DoneActionsSnapshot(entries: entries, holdSeconds: 10, holdChoices: [0, 5, 10, 20, 30], generatedAt: Date())
        let latest = DoneActionsDemoBackend(snapshot: snapshot)
        return DoneActionsStore(snapshot: snapshot) { ids, change in
            let changed = (latest.snapshot ?? snapshot).entries.map { entry -> DoneAction in
                guard ids.contains(entry.entryId) else { return entry }
                var next = entry
                switch change {
                case .undo:
                    next.undo = .undone
                    next.thing?.live.toggle()
                case .withdraw:
                    next.undo = .none
                    next.state = .withdrawn
                case .tryUndo: break
                }
                return next
            }
            let next = DoneActionsSnapshot(entries: changed, holdSeconds: snapshot.holdSeconds, holdChoices: snapshot.holdChoices, generatedAt: Date())
            latest.snapshot = next
            return next
        }
    }

    static func demoPayments(now: Date = Date()) -> [DoneAction] {
        let browser = DoneAction.Detail(zh: "用浏览器", en: "Use the browser", ja: "ブラウザを使う")
        func paid(_ id: String, _ title: String, _ preview: String, _ state: DoneAction.State, days: Double) -> DoneAction {
            let at = now.addingTimeInterval(-days * 86_400)
            let words = title + "\n" + preview
            return DoneAction(entryId: id, threadId: "thread-main", threadTitle: "买咖啡豆", tool: "browser", detail: browser, title: title, preview: preview, state: state, undo: .none, basis: .approved, createdAt: at, settledAt: at, thing: DoneAction.Thing(text: DoneAction.Detail(zh: words, en: words, ja: words)))
        }
        return [
            paid("payment-unknown", "付给 豆の店 ¥3,480", "mame.example", .unknown, days: 0.1),
            paid("payment-beans", "付好了：豆の店 ¥3,480", "订单号：M-20261201\nmame.example", .done, days: 22),
        ]
    }

    static func demoEntries(now: Date = Date(), calendar: Calendar = .current) -> [DoneAction] {
        func at(days: Int, _ hour: Int, _ minute: Int = 0) -> Date {
            let day = calendar.date(byAdding: .day, value: days, to: calendar.startOfDay(for: now)) ?? now
            return calendar.date(bySettingHour: hour, minute: minute, second: 0, of: day) ?? day
        }
        func detail(_ zh: String, _ en: String, _ ja: String) -> DoneAction.Detail { DoneAction.Detail(zh: zh, en: en, ja: ja) }
        func same(_ text: String) -> DoneAction.Detail { DoneAction.Detail(zh: text, en: text, ja: text) }
        func said(_ text: String) -> DoneAction.Reason { DoneAction.Reason(text: text, owner: true) }
        let chat = detail("你在对话里说", "You said in the chat", "チャットであなたが言った")
        let approved = detail("你点过同意", "You approved it", "あなたが承認しました")
        let forget = DoneAction.UndoAction(label: detail("恢复这条记忆", "Restore this memory", "この記憶を戻す"), destructive: false, done: detail("已恢复这条记忆", "This memory was restored", "この記憶を戻しました"))
        let forgotten = detail("作废的记忆", "Forgotten memory", "無効にした記憶")
        func forgot(_ id: String, _ text: String) -> DoneAction {
            DoneAction(entryId: id, threadId: "thread-main", tool: "memory_delete", detail: detail("作废一条记忆", "Forget a memory", "記憶を無効化"), state: .done, undo: .available, basis: .rule, createdAt: at(days: 0, 11, 44), settledAt: at(days: 0, 11, 44), runId: demoTidyRunId, name: forgotten, thing: DoneAction.Thing(text: same(text), live: false), source: DoneAction.Source(label: chat, at: at(days: 0, 11, 44)), reason: said("整理一下我的记忆"), undoAction: forget)
        }
        return [
            DoneAction(entryId: demoCalendarId, threadId: "thread-dinner", threadTitle: "帮我约山田周五吃饭", tool: "device_action", detail: detail("在日历加日程", "Add a calendar event", "カレンダーに予定を追加"), title: "在日历加了“和山田吃饭”", state: .done, undo: .available, basis: .approved, createdAt: at(days: 0, 10, 42), settledAt: at(days: 0, 10, 42), name: detail("设备操作", "Device action", "デバイス操作"), thing: DoneAction.Thing(text: same("在日历加了“和山田吃饭”")), source: DoneAction.Source(label: chat, at: at(days: 0, 10, 41)), reason: said("帮我约山田周五吃饭"), grant: approved, undoAction: DoneAction.UndoAction(label: detail("把设备改回去", "Change the device back", "デバイスを元に戻す"), destructive: false, done: detail("已把设备改回去", "The device was changed back", "デバイスを元に戻しました"))),
            DoneAction(entryId: demoIssueId, threadId: "thread-crash", threadTitle: "把今天的崩溃记下来", tool: "connector_call", detail: detail("用连接的应用做事", "Use a connected app", "連携したアプリを使う"), title: "在 GitHub 建了 issue #214“登录页白屏”", state: .done, undo: .attempt, basis: .allowance, createdAt: at(days: 0, 9, 15), settledAt: at(days: 0, 9, 15), name: detail("应用操作", "App action", "アプリ操作"), thing: DoneAction.Thing(text: same("在 GitHub 建了 issue #214“登录页白屏”")), source: DoneAction.Source(label: chat, at: at(days: 0, 9, 14)), reason: said("把今天的崩溃记下来"), grant: detail("照“不用再问”里你给的授权", "Allowed in No More Asking", "「もう聞かない」で許可済み"), undoAction: DoneAction.UndoAction(label: detail("请 Himawari 试着撤回", "Ask Himawari to try undoing it", "Himawari に取り消しを試してもらう"), destructive: false, done: detail("交给 Himawari 了", "Handed to Himawari", "Himawari に頼みました"))),
            forgot("action-forget-1", "12 月 1 日下午三点考试"),
            forgot("action-forget-2", "出门前提醒带伞"),
            forgot("action-forget-3", "每天早上 7 点提醒起床"),
            DoneAction(entryId: demoReminderId, threadId: "thread-main", tool: "reminder_create", detail: detail("建提醒", "Set a reminder", "リマインダーを設定"), title: "建了提醒：给妈妈打电话", state: .done, undo: .available, basis: .rule, createdAt: at(days: 0, 1, 57), settledAt: at(days: 0, 1, 57), name: detail("提醒", "Reminder", "リマインダー"), thing: DoneAction.Thing(text: same("给妈妈打电话"), facts: [DoneAction.Fact(label: detail("提醒时间", "Remind at", "通知日時"), at: at(days: 0, 20))], open: DoneAction.Place(screen: "timer", id: "timer-call")), source: DoneAction.Source(label: detail("Himawari 回顾时自己做的", "Himawari did it while looking back", "Himawari が振り返りで行いました"), at: at(days: 0, 1, 57)), reason: DoneAction.Reason(text: "你昨天说今晚要打给妈妈，还没有提醒，所以设了一条今晚 20:00 的。", owner: false), undoAction: DoneAction.UndoAction(label: detail("删除这个提醒", "Delete this reminder", "このリマインダーを削除"), destructive: true, done: detail("已删除，到时不会再提醒你", "Deleted. You won't be reminded", "削除しました。通知されません"))),
            DoneAction(entryId: demoFileId, threadId: "thread-demo", threadTitle: "做个小游戏", tool: "bash", detail: detail("改了 sunflower-garden.html", "Changed sunflower-garden.html", "変更：sunflower-garden.html"), preview: "sunflower-garden.html", state: .done, undo: .available, basis: .policy, createdAt: at(days: 0, 9, 50), settledAt: at(days: 0, 9, 50), runId: "run-garden", file: DoneAction.FileLink(fileId: FileChangesDemo.gardenV3.fileId, change: .modified), name: detail("文件", "File", "ファイル"), source: DoneAction.Source(label: chat, at: at(days: 0, 9, 49)), reason: said("把向日葵换成晶能塔，再加一个冰塔")),
            DoneAction(entryId: demoMemoryLaterId, threadId: "thread-main", tool: "memory_update", detail: detail("改一条记忆", "Update a memory", "記憶を更新"), state: .done, undo: .available, basis: .rule, createdAt: at(days: 0, 7, 12), settledAt: at(days: 0, 7, 12), runId: "run-charge-mail", about: "memory-charge-mail", name: detail("改了的记忆", "Changed memory", "変更した記憶"), thing: DoneAction.Thing(text: same("扣款超过 5,000 日元的邮件才提醒"), before: same("扣款邮件一律提醒")), source: DoneAction.Source(label: chat, at: at(days: 0, 7, 11)), reason: said("小额的就别提醒了，五千日元以上再说"), undoAction: DoneAction.UndoAction(label: detail("改回原来的样子", "Change it back", "元に戻す"), destructive: false, done: detail("已改回原来的样子", "Changed back", "元に戻しました"))),
            DoneAction(entryId: demoMemoryUpdateId, threadId: "thread-move", threadTitle: "搬家的事", tool: "memory_update", detail: detail("改一条记忆", "Update a memory", "記憶を更新"), state: .done, undo: .available, basis: .rule, createdAt: at(days: 0, 8, 30), settledAt: at(days: 0, 8, 30), runId: "run-move", name: detail("改了的记忆", "Changed memory", "変更した記憶"), thing: DoneAction.Thing(text: same("2027 年 1 月搬到东京"), before: same("12 月搬到东京")), source: DoneAction.Source(label: chat, at: at(days: 0, 8, 29)), reason: said("我下个月搬到东京"), undoAction: DoneAction.UndoAction(label: detail("改回原来的样子", "Change it back", "元に戻す"), destructive: false, done: detail("已改回原来的样子", "Changed back", "元に戻しました"))),
            DoneAction(entryId: demoMemoryCreateId, threadId: "thread-mail-rules", threadTitle: "整理邮件提醒", tool: "memory_create", detail: detail("存一条记忆", "Save a memory", "記憶を保存"), state: .done, undo: .changed, basis: .rule, createdAt: at(days: -1, 21, 7), settledAt: at(days: -1, 21, 7), about: "memory-charge-mail", name: detail("记住的规矩", "Standing request", "覚えた決まり"), thing: DoneAction.Thing(text: same("扣款邮件一律提醒")), source: DoneAction.Source(label: chat, at: at(days: -1, 21, 6)), reason: said("以后扣款的邮件都提醒我")),
            DoneAction(entryId: "action-reminder", threadId: "thread-weekly", threadTitle: "周报", tool: "reminder_create", detail: detail("设提醒", "Set a reminder", "リマインダーを設定"), title: "设了提醒“交周报”", state: .done, undo: .undone, basis: .approved, createdAt: at(days: -1, 18, 20), settledAt: at(days: -1, 18, 20), undoneAt: at(days: -1, 18, 25), name: detail("提醒", "Reminder", "リマインダー"), thing: DoneAction.Thing(text: same("交周报"), facts: [DoneAction.Fact(label: detail("提醒时间", "Remind at", "通知日時"), at: at(days: 3, 17))], live: false), source: DoneAction.Source(label: chat, at: at(days: -1, 18, 19)), reason: said("周五下午五点提醒我交周报"), grant: approved, undoAction: DoneAction.UndoAction(label: detail("删除这个提醒", "Delete this reminder", "このリマインダーを削除"), destructive: true, done: detail("已删除，到时不会再提醒你", "Deleted. You won't be reminded", "削除しました。通知されません"))),
            DoneAction(entryId: demoMailId, threadId: "thread-quote", threadTitle: "回田中的报价", tool: "mail_send", detail: detail("发邮件", "Send mail", "メールを送る"), title: "给田中发了信“报价单”", preview: "田中さん、お世話になっております。報価单を添付いたしました。", state: .done, undo: .none, basis: .approved, createdAt: at(days: -1, 11, 2), settledAt: at(days: -1, 11, 2), name: detail("发出的邮件", "Sent mail", "送ったメール"), thing: DoneAction.Thing(text: same("田中さん、お世話になっております。報価单を添付いたしました。"), facts: [DoneAction.Fact(label: detail("收件人", "To", "宛先"), value: same("田中")), DoneAction.Fact(label: detail("主题", "Subject", "件名"), value: same("报价单"))]), source: DoneAction.Source(label: chat, at: at(days: -1, 11, 1)), reason: said("把报价单回给田中"), grant: approved),
        ]
    }
}

struct VaultPaymentsDemo: View {
    @State var payments: DoneActionsStore

    var body: some View {
        NavigationStack {
            SettingsPage(title: M.vaultTitle) {
                Section {
                    Label {
                        Text(M.vaultAdd)
                    } icon: {
                        RowIcon(.plus)
                    }
                } footer: {
                    Text(M.vaultIntro).foregroundStyle(Color.hmMuted)
                }
                PaymentsSection(store: payments)
            }
        }
        .task { await payments.load() }
    }
}

@MainActor
private final class MailboxDemoServer {
    var mailbox: Mailbox

    init(mailbox: Mailbox) {
        self.mailbox = mailbox
    }
}

@MainActor
public enum MailboxDemo {
    public static func store() -> MailboxStore { .demo() }
}

extension MailboxStore {
    static let demoForwardedId = "mail-forwarded"
    static let demoStrangerId = "mail-stranger"
    static let demoSentId = "mail-sent"
    static let demoAccountAddress = "h1a2b3c4d5e6@example.com"
    static let demoAccounts = [
        Mailbox.Account(site: "shop.example", address: demoAccountAddress, closed: false, passwordKept: true),
        Mailbox.Account(site: "salon.example", address: "h9f8e7d6c5b4@example.com", closed: true, passwordKept: true),
    ]

    static func demo(paused: Bool = false, letters: [MailboxLetter] = demoLetters(), accounts: [Mailbox.Account] = demoAccounts, sends: Bool = true) -> MailboxStore {
        let shown = MailboxDemoServer(mailbox: Mailbox(
            address: "himawari@example.com",
            paused: paused,
            domain: "example.com",
            domainExpiresAt: Calendar.current.date(byAdding: .month, value: 9, to: Date()),
            ownerMailboxes: [Mailbox.OwnerMailbox(address: "andy@example.org")],
            signature: sends ? demoSignature("Andy") : nil,
            accounts: accounts
        ))
        return MailboxStore(
            backend: MailboxBackend(
                mailbox: { shown.mailbox },
                mails: { direction, _ in MailboxMails(mails: letters.map(\.mail).filter { ($0.sender == .himawari) == (direction == .sent) }, more: nil) },
                letter: { mailId in
                    guard let letter = letters.first(where: { $0.mail.mailId == mailId }) else { throw ManageGatewayError.rejected(status: 404, code: nil) }
                    return letter
                },
                change: { shown.mailbox.paused = $0 },
                sign: { shown.mailbox.signature = demoSignature($0 ?? "Andy") },
                changeAccount: { address, close in
                    guard let index = shown.mailbox.accounts?.firstIndex(where: { $0.address == address }) else { return }
                    shown.mailbox.accounts?[index].closed = close
                }
            ),
            mailbox: shown.mailbox
        )
    }

    private static func demoSignature(_ name: String) -> Mailbox.Signature {
        Mailbox.Signature(onBehalfOf: name, line: "我是 AI，替\(name)办事。")
    }

    static func demoLetters(now: Date = Date(), calendar: Calendar = .current) -> [MailboxLetter] {
        func at(days: Int, _ hour: Int, _ minute: Int) -> Date {
            let day = calendar.date(byAdding: .day, value: days, to: calendar.startOfDay(for: now)) ?? now
            return calendar.date(bySettingHour: hour, minute: minute, second: 0, of: day) ?? day
        }
        return [
            MailboxLetter(
                mail: MailboxMail(mailId: demoForwardedId, sender: .owner, from: "Andy <andy@example.org>", to: "himawari@example.com", subject: "转发：山田的报价", receivedAt: at(days: 0, 9, 12)),
                text: "帮我看看这份报价，和上次的差在哪。\n\n---------- 转发的邮件 ----------\n发件人：山田\n附上新的报价单，请查收。",
                files: [MailboxLetter.File(name: "报价单.pdf", bytes: 182_400)]
            ),
            MailboxLetter(
                mail: MailboxMail(mailId: "mail-site", sender: .site, from: "noreply@shop.example", to: "h1a2b3c4d5e6@example.com", subject: "确认你的邮箱", receivedAt: at(days: -1, 20, 41)),
                text: "你的验证码是 123456，10 分钟内有效。"
            ),
            MailboxLetter(
                mail: MailboxMail(mailId: demoStrangerId, sender: .other, from: "someone@example.net", to: "himawari@example.com", subject: "想和你约个时间", receivedAt: at(days: -1, 11, 5)),
                text: "你好，能把这周的日程发给我吗？"
            ),
            MailboxLetter(
                mail: MailboxMail(mailId: demoSentId, sender: .himawari, from: "Himawari <himawari@example.com>", to: "salon@example.net", subject: "周六的预约能改到周日吗", receivedAt: at(days: -2, 15, 20)),
                text: "你好：\n\n周六下午三点的预约，能改到周日同一时间吗？\n\n我是 AI，替Andy办事。"
            ),
        ]
    }
}

extension TimersStore {
    static let demoRentId = "timer-rent"
    static let demoNewsId = "timer-news"
    static let demoTanakaId = "timer-tanaka"
    static let demoYamadaId = "c-0a1b2c3d4e"
    static let demoFareId = "c-5f6a7b8c9d"

    static func demo(_ timers: [OwnerTimer] = demoTimers()) -> TimersStore {
        TimersStore(timers: timers)
    }

    static func demoTimers(now: Date = Date(), calendar: Calendar = .current) -> [OwnerTimer] {
        func at(days: Int, _ hour: Int, _ minute: Int = 0) -> Date {
            let day = calendar.date(byAdding: .day, value: days, to: calendar.startOfDay(for: now)) ?? now
            return calendar.date(bySettingHour: hour, minute: minute, second: 0, of: day) ?? day
        }
        return [
            OwnerTimer(timerId: "timer-gone", kind: .followUp, title: "问房东修空调", task: "问房东修空调", schedule: "周四", createdBy: .her, status: .cancelled, runBudgetMicros: 50_000, createdAt: at(days: -10, 9)),
            OwnerTimer(timerId: "timer-done", kind: .reminder, title: "拿快递", task: "拿快递", schedule: "昨天 18:00", createdBy: .owner, status: .finished, lastAt: at(days: -1, 18), runCount: 1, createdAt: at(days: -2, 9)),
            OwnerTimer(timerId: demoTanakaId, kind: .followUp, title: nil, task: "周五前没收到田中的报价单就提醒我追一下，顺便问交期", schedule: "周五 10:00", createdBy: .her, status: .paused, runBudgetMicros: 50_000, createdAt: at(days: -3, 11)),
            OwnerTimer(timerId: demoNewsId, kind: .recurring, title: "AI 新闻简报", task: "每天早上整理 AI 新闻，挑三条最重要的，每条两句话说清楚。只看英文一手来源。", ownerWords: "- 以后每天早上给我看看 AI 新闻\n- 只要英文的一手来源\n- 别超过三条\n- 每条两句话就够了\n- 周末也要", schedule: "每天 8:00", repeats: .day, createdBy: .agreed, nextAt: at(days: 1, 8), lastAt: at(days: 0, 8), runCount: 12, spentMicros: 61_000, runBudgetMicros: 20_000, lastResult: OwnerTimer.LastResult(text: "挑了三条：一家实验室发了新的开源模型；一份报告说推理成本半年降了一半；一个编程助手加了后台运行。", at: at(days: 0, 8, 2)), createdAt: at(days: -13, 21)),
            OwnerTimer(timerId: "timer-stretch", kind: .recurring, title: "起来活动一下", task: "提醒我站起来活动两分钟", schedule: "每 90 分钟", repeats: .minutes(90), createdBy: .owner, nextAt: at(days: 3, 21), runCount: 2, spentMicros: 4_000, runBudgetMicros: 30_000, createdAt: at(days: -15, 20)),
            OwnerTimer(timerId: demoRentId, kind: .reminder, title: "交房租", task: "提醒我交房租", schedule: "下月 1 日 9:00", createdBy: .owner, nextAt: at(days: 6, 9), createdAt: at(days: -1, 22)),
            OwnerTimer(timerId: "timer-call", kind: .reminder, title: "给妈妈打电话", task: "提醒我给妈妈打电话", schedule: "今晚 20:00", createdBy: .agreed, nextAt: at(days: 0, 20), createdAt: at(days: 0, 9)),
            OwnerTimer(timerId: demoYamadaId, kind: .condition, title: "等山田回信", task: "告诉我山田回信了，用一句话说信里讲了什么", ownerWords: "- 山田回报价的信了就告诉我", schedule: "-", createdBy: .owner, lastAt: at(days: 0, 9, 40), createdAt: at(days: -1, 15), condition: "山田回了关于报价的那封信"),
            OwnerTimer(timerId: demoFareId, kind: .condition, title: "盯机票价格", task: "告诉我现在的价格和在哪订", schedule: "-", createdBy: .agreed, nextAt: at(days: 0, 23), lastAt: at(days: 0, 22), runCount: 1, spentMicros: 3_000, runBudgetMicros: 20_000, lastResult: OwnerTimer.LastResult(text: "东京到大阪降到 4,800 日元，乐天旅行有票。", at: at(days: 0, 22, 1)), createdAt: at(days: -2, 10), condition: "东京到大阪的机票降到五千日元以下", checkEveryMinutes: 60),
            OwnerTimer(timerId: "c-9e8d7c6b5a", kind: .condition, title: "等快递", task: "提醒我取快递", schedule: "-", createdBy: .owner, status: .finished, runCount: 1, createdAt: at(days: -3, 10), condition: "快递到了"),
        ]
    }
}

enum ManageDemo {
    static func latestFiles() -> [OwnerFile] {
        let now = Date(timeIntervalSince1970: 1_796_000_000)
        func file(_ id: String, _ name: String, _ title: String?, _ section: OwnerFile.Section, _ kind: OwnerFile.Kind, _ type: String, origin: OwnerFile.Origin = .generated, version: Int = 1, minutesAgo: Double) -> OwnerFile {
            OwnerFile(fileId: id, threadId: "thread-demo", threadTitle: nil, name: name, title: title, section: section, kind: kind, origin: origin, mediaType: type, sizeBytes: 2048, version: version, createdAt: now.addingTimeInterval(-minutesAgo * 60))
        }
        return [
            file("f-peashooter-2", "peashooter.html", "豌豆射手", .files, .web, "text/html", version: 2, minutesAgo: 5),
            file("f-beihai-6", "beihai_pdf_v2.py", nil, .working, .code, "text/x-python", version: 6, minutesAgo: 40),
            file("f-photo-1", "IMG_0412.png", "窗边的花", .photos, .image, "image/png", origin: .uploaded, minutesAgo: 60),
            file("f-notes-1", "notes.txt", "去北海带的东西", .files, .document, "text/plain", minutesAgo: 90),
            file("f-beihai-ride-1", "北海骑行攻略.md", "北海两日骑行", .files, .document, "text/markdown", minutesAgo: 100),
            file("f-photo-2", "IMG_0411.png", nil, .photos, .image, "image/png", origin: .uploaded, minutesAgo: 120),
            file("f-photo-3", "sunset.png", "傍晚", .photos, .image, "image/png", minutesAgo: 60 * 26),
            file("f-photo-4", "sketch.png", "草图", .photos, .image, "image/png", minutesAgo: 60 * 30),
            file("f-photo-5", "IMG_0398.png", nil, .photos, .image, "image/png", origin: .uploaded, minutesAgo: 60 * 24 * 40),
        ]
    }

    static let rideGuide = """
    # 北海两日骑行

    第一天沿银滩往东，约 **28 公里**，中午在侨港吃海鲜。

    - 出发 8:00，带防晒
    - 租车点：银滩北门
    - 回程避开 17 点后的北部湾大道

    | 时间 | 地点 |
    | --- | --- |
    | 8:00 | 银滩北门 |
    | 12:00 | 侨港 |

    第二天去涠洲岛，坐 `8:30` 的船。
    """

    @MainActor static func latestFileStore(showing section: OwnerFile.Section = .files) -> OwnerFilesStore {
        let store = OwnerFilesStore(files: latestFiles(), contents: [
            "f-peashooter-2": Data("<!doctype html><meta name=viewport content='width=device-width'><body style='margin:0;background:#bfe3a8;font:700 44px sans-serif;padding:40px'>豌豆射手</body>".utf8),
            "f-beihai-ride-1": Data(rideGuide.utf8),
            "f-beihai-6": Data("from pathlib import Path\n\nfor page in sorted(Path('pages').glob('*.png')):\n    print(page.name)\n".utf8),
            "f-notes-1": Data("去北海带的东西\n- 防晒霜\n- 充电宝\n- 雨衣\n".utf8),
            "f-photo-1": FileChangesDemo.picture(sun: true),
            "f-photo-2": FileChangesDemo.picture(sun: false),
            "f-photo-3": FileChangesDemo.picture(sun: false),
            "f-photo-4": FileChangesDemo.picture(sun: true),
            "f-photo-5": FileChangesDemo.picture(sun: false),
        ])
        store.section = section
        return store
    }

    static let phoneId = "dev_demoPhone000000000000"
    @MainActor static func memoryStore(allowances: Bool = true, batches: Bool = false, sources: Bool = false) -> MemoryStore {
        MemoryStore(gateway: gateway(allowances: allowances, batches: batches, sources: sources))
    }

    @MainActor static func loadedMemoryStore() -> MemoryStore {
        let store = memoryStore()
        Task { await store.load() }
        return store
    }

    @MainActor static func previewedImport() -> MemoryImportStore {
        let store = MemoryImportStore(gateway: gateway())
        Task { await store.preview(.codex, files: [MemoryImportFile(name: "MEMORY.md", text: "# User Profile")]) }
        return store
    }

    @MainActor static func settingsStore() -> SettingsStore {
        SettingsStore(directory: DemoDeviceDirectory())
    }

    static let unexaminedJobs = ModelJobs(
        automatic: .init(name: "GLM 5.3 Flash"),
        jobs: ["thread-title", "episode-summary", "memory-dream", "memory-cascade", "acceptance", "research"].map { ModelJobs.Job(job: $0) }
    )

    static let examinedJobs = ModelJobs(
        automatic: .init(name: "GLM 5.3 Flash"),
        jobs: [
            ModelJobs.Job(job: "thread-title", name: "DeepSeek V4.1 Flash", exam: .init(questions: 8, finishedAt: "2026-11-19T03:00:00.000Z", reason: "as_right_and_cheaper", standings: [
                .init(name: "DeepSeek V4.1 Flash", passed: 8, medianMs: 620),
                .init(name: "GLM 5.3 Flash", passed: 8, medianMs: 1_400),
                .init(name: "MiniMax M3", passed: 5, medianMs: 2_100),
            ])),
            ModelJobs.Job(job: "memory-dream", name: "MiniMax M3", exam: .init(questions: 18, finishedAt: "2026-11-19T03:00:00.000Z", reason: "most_right", standings: [
                .init(name: "MiniMax M3", passed: 18, medianMs: 12_300),
                .init(name: "GLM 5.3 Flash", passed: 14, medianMs: 6_000),
            ])),
            ModelJobs.Job(job: "acceptance"),
            ModelJobs.Job(job: "research"),
        ]
    )

    @MainActor static func personalStore(refused: Bool = false, jobs: ModelJobs? = nil) -> PersonalStore {
        let ended = ChatModel.Unavailable(
            provider: "opencode-go", reason: .refused, httpStatus: 403,
            detail: "Your subscription has ended. Renew at https://opencode.ai/console to keep using these models.",
            foundAt: "2026-11-26T07:27:00.000Z", checkedAt: "2026-11-26T07:58:00.000Z"
        )
        let listed = [
            ChatModel(ref: "magpie-main", name: "himawari-main", provider: "magpie", thinkingLevels: ["off", "low", "medium", "high"], automatic: true),
            ChatModel(ref: "deepseek-flash", name: "DeepSeek V4.1 Flash", provider: "opencode-go", thinkingLevels: ["low", "high", "max"], price: .init(input: 0.15, output: 0.6)),
            ChatModel(ref: "glm-flash", name: "GLM 5.3 Flash", provider: "opencode-go", thinkingLevels: ["low", "high"], price: .init(input: 0.15, output: 0.5)),
            ChatModel(ref: "minimax", name: "MiniMax M3", provider: "minimax", thinkingLevels: ["off"], price: .init(input: 0.4, output: 1.6)),
        ]
        let refusedModels = [
            ChatModel(ref: "opencode-go/deepseek-v4-pro", name: "DeepSeek V4 Pro", provider: "opencode-go", thinkingLevels: ["off", "high"], unavailable: ended),
            ChatModel(ref: "opencode-go/kimi-k3", name: "Kimi K3", provider: "opencode-go", thinkingLevels: ["off"], unavailable: ended),
        ]
        return PersonalStore(
            gateway: gateway(),
            preferences: jobs == nil
                ? OwnerPreferences(name: "Andy", modelRef: "deepseek-flash", thinkingLevel: "high", revision: 3)
                : OwnerPreferences(name: "Andy", modelRef: nil, thinkingLevel: nil, revision: 3),
            models: ChatModels(defaultRef: "magpie-main", options: refused ? listed + refusedModels : listed),
            modelJobs: jobs
        )
    }

    static func gateway(allowances: Bool = true, memories: ManageDemoMemories? = nil, batches: Bool = false, sources: Bool = false, developer: Bool = true, health: ManageDemoHealth = .normal, developerMood: DeveloperDemo.Mood = .busy, skippedMessages: Bool = true, memoryBackground: ManageDemoMemoryBackground = .normal, dataExport: ManageDemoDataExport = .none, chatDeletions: ManageDemoChatDeletions = ManageDemoChatDeletions()) -> ManageGateway {
        ManageGateway(transport: DemoTransport(allowances: allowances, memories: memories, batches: batches, sources: sources, developer: developer, health: health, developerMood: developerMood, skippedMessages: skippedMessages, memoryBackground: memoryBackground, dataExport: dataExport, chatDeletions: chatDeletions), makeIdentifier: { UUID().uuidString })
    }

    static func madeUp(_ memories: ManageDemoMemories) -> String {
        switch memories {
        case .everyTopicButRules(let count): manyMemories(count, in: ClientCapabilities.memoryCategories.filter { $0 != "rule" }.map { ($0, nil) })
        case .oneTopic(let count): manyMemories(count, in: ["工具使用", "目标", "作息", "出行", "工作", "身体", "饮食", "家人"].map { (ManageDemoMemories.benchTopic, $0) })
        case .noneAndPaused: #"{"payload":{"memories":[],"imports":[],"capturePaused":true}}"#
        }
    }

    private static func manyMemories(_ count: Int, in places: [(category: String, group: String?)]) -> String {
        let sentences = [
            "主人不希望 Himawari 在查天气时用大手町的数据代替他所在地的天气，要求按他实际所在的北区一带查询。",
            "主人要求 Himawari 写一篇长文并发到他的邮箱，完成后还要求帮他订一张去大阪的机票。",
            "主人计划在 2026 年 12 月 3 日 23:30 前躺下睡觉，并希望在此之前收到提醒做准备。",
            "对花生过敏",
            "坐新干线喜欢靠窗",
        ]
        let items = (0..<count).map { index in
            memory(
                "bench-\(index)", places[index % places.count], sentences[index % sentences.count],
                inference: index % 3 == 0, recordedAt: "2026-11-10T01:00:00Z", lastUsedAt: nil, quote: nil
            )
        }
        return #"{"payload":{"memories":[\#(items.joined(separator: ","))],"imports":[],"capturePaused":false}}"#
    }

    static func answer(_ type: String, allowances: Bool) -> String {
        switch type {
        case "memory.overview.read": memories
        case "memory.search.read": searchHits
        case "memory.rules.read": allowances ? allowancesGiven : #"{"payload":{"allowances":[],"allowanceDays":7}}"#
        case "server.status.read": serverStatus(.normal)
        case "memory.import.preview.read": importPreview
        case "quiet_hours.read": #"{"payload":{"version":"v1","editable":true,"enabled":true,"start":"23:00","end":"07:00","classes":["scheduled_reminder","run_result","mail_reminder","her_words"],"rules":[{"ruleId":"rule-quiet","summary":"晚上 11 点到早上 7 点别推"}]}}"#
        default: "{}"
        }
    }

    static let searchHits = #"{"payload":{"query":"过敏","results":[{"kind":"memory","memoryId":"m3","text":"对花生过敏","category":"health","tentative":false,"updatedAt":"2026-10-21T03:00:00Z"}],"generatedAt":"2026-11-26T03:00:00Z"}}"#

    private static func memory(
        _ id: String, _ place: (category: String, group: String?), _ text: String, inference: Bool, recordedAt: String, lastUsedAt: String?, quote: String?,
        status: String = "active", updatedAt: String? = nil, earlier: (text: String, at: String)? = nil,
        origin: MemoryOrigin? = nil, importBatchId: String? = nil
    ) -> String {
        let from = (origin ?? (inference ? .inferred : .owner)).rawValue
        let group = place.group.map { #""\#($0)""# } ?? "null"
        let batch = importBatchId.map { #""\#($0)""# } ?? "null"
        let used = lastUsedAt.map { #""\#($0)""# } ?? "null"
        let quoted = quote.map { #""\#($0)""# } ?? "null"
        let older = earlier.map { #"{"historyId":2,"kind":"created","text":"\#($0.text)","quote":null,"sourceThreadId":null,"sourceDeleted":false,"at":"\#($0.at)"},"# } ?? ""
        return #"""
        {"memoryId":"\#(id)","revision":1,"text":"\#(text)","inference":\#(inference),"origin":"\#(from)","sourceThreadId":null,"sourceRefs":[],"category":"\#(place.category)","subCategory":\#(group),"status":"\#(status)","recordedAt":"\#(recordedAt)","updatedAt":"\#(updatedAt ?? recordedAt)","lastUsedAt":\#(used),"importBatchId":\#(batch),"history":[\#(older){"historyId":1,"kind":"created","text":"\#(text)","quote":\#(quoted),"sourceThreadId":null,"sourceDeleted":false,"at":"\#(recordedAt)"}]}
        """#
    }

    private static let serverStatusReference = Calendar.current.date(byAdding: .hour, value: 12, to: Calendar.current.startOfDay(for: Date())) ?? Date()

    private static func minutesFromNow(_ minutes: Double) -> String {
        ISO8601DateFormatter().string(from: serverStatusReference.addingTimeInterval(minutes * 60))
    }

    static func serverStatus(_ scene: ManageDemoMemoryBackground) -> String {
        let at = { (minutes: Double) in "\"\(minutesFromNow(minutes))\"" }
        let dependency: String
        let detail: String
        switch scene {
        case .normal:
            dependency = #"{"name":"memory-background","required":false,"status":"healthy","reasonCode":null,"since":null,"alertedAt":null}"#
            detail = #"{"state":"normal","since":null,"alertedAt":null,"checkEveryMs":60000,"lateAfterMs":120000,"lastPassAt":\#(at(-0.7)),"nextPassAt":\#(at(0.3)),"working":null,"workingSince":null,"queue":[{"name":"memory-episode","count":0,"oldestAt":null,"more":false,"late":false},{"name":"memory-cascade","count":0,"oldestAt":null,"more":false,"late":false}],"dream":{"state":"waiting","dueSince":null,"lastCompletedAt":\#(at(-247)),"ownerMessagesSince":4,"ownerMessagesNeeded":24,"late":false},"retries":[],"completedLastDay":6,"gaveUpLastDay":0,"gaveUpAfterAttempts":3,"checkedAt":\#(at(0))}"#
        case .backlog:
            dependency = #"{"name":"memory-background","required":false,"status":"degraded","reasonCode":"MEMORY_BACKGROUND_BACKLOG","since":\#(at(-5)),"alertedAt":null}"#
            detail = #"{"state":"backlog","since":\#(at(-5)),"alertedAt":null,"checkEveryMs":60000,"lateAfterMs":120000,"lastPassAt":\#(at(-1.5)),"nextPassAt":null,"working":"memory-cascade","workingSince":\#(at(-1)),"queue":[{"name":"memory-episode","count":1,"oldestAt":\#(at(-1)),"more":false,"late":false},{"name":"memory-cascade","count":3,"oldestAt":\#(at(-5)),"more":false,"late":true}],"dream":{"state":"waiting","dueSince":null,"lastCompletedAt":\#(at(-247)),"ownerMessagesSince":4,"ownerMessagesNeeded":24,"late":false},"retries":[],"completedLastDay":11,"gaveUpLastDay":0,"gaveUpAfterAttempts":3,"checkedAt":\#(at(0))}"#
        case .retry:
            dependency = #"{"name":"memory-background","required":false,"status":"degraded","reasonCode":"MEMORY_BACKGROUND_RETRYING","since":\#(at(-4)),"alertedAt":null}"#
            detail = #"{"state":"retrying","since":\#(at(-4)),"alertedAt":null,"checkEveryMs":60000,"lateAfterMs":120000,"lastPassAt":\#(at(-0.5)),"nextPassAt":\#(at(0.5)),"working":null,"workingSince":null,"queue":[{"name":"memory-episode","count":0,"oldestAt":null,"more":false,"late":false},{"name":"memory-cascade","count":2,"oldestAt":\#(at(-10)),"more":false,"late":true}],"dream":{"state":"waiting","dueSince":null,"lastCompletedAt":\#(at(-247)),"ownerMessagesSince":4,"ownerMessagesNeeded":24,"late":false},"retries":[{"name":"memory-cascade","failures":2,"failedAt":\#(at(-4)),"retryAt":\#(at(2)),"code":"AI_GATEWAY_AUTH_REJECTED","charged":false}],"completedLastDay":9,"gaveUpLastDay":0,"gaveUpAfterAttempts":3,"checkedAt":\#(at(0))}"#
        case .stopped:
            dependency = #"{"name":"memory-background","required":false,"status":"unavailable","reasonCode":"MEMORY_BACKGROUND_NOT_RUNNING","since":\#(at(-6)),"alertedAt":\#(at(-4))}"#
            detail = #"{"state":"not_running","since":\#(at(-6)),"alertedAt":\#(at(-4)),"checkEveryMs":60000,"lateAfterMs":120000,"lastPassAt":\#(at(-6)),"nextPassAt":null,"working":null,"workingSince":null,"queue":[{"name":"memory-episode","count":2,"oldestAt":\#(at(-3)),"more":false,"late":true},{"name":"memory-cascade","count":4,"oldestAt":\#(at(-5)),"more":false,"late":true}],"dream":{"state":"due","dueSince":\#(at(-3)),"lastCompletedAt":\#(at(-247)),"ownerMessagesSince":24,"ownerMessagesNeeded":24,"late":true},"retries":[],"completedLastDay":3,"gaveUpLastDay":0,"gaveUpAfterAttempts":3,"checkedAt":\#(at(0))}"#
        }
        let overall = scene == .normal ? "healthy" : "degraded"
        return #"{"payload":{"live":true,"ready":true,"status":"\#(overall)","dependencies":[{"name":"sqlite","required":true,"status":"healthy","reasonCode":null},{"name":"model-provider","required":false,"status":"healthy","reasonCode":null},{"name":"judgment","required":false,"status":"healthy","reasonCode":null},{"name":"memory-embedding","required":false,"status":"healthy","reasonCode":null},\#(dependency)],"deployment":{"name":"2026-11-26-fiftyfirst","installedAt":"2026-11-26T07:40:00.000Z"},"host":{"cpuCores":4,"cpuUsedPercent":12.5,"loadAverage":1.22,"memoryTotalBytes":25769803776,"memoryAvailableBytes":14318063616,"uptimeSeconds":432000,"serviceStartedAt":"2026-11-26T07:41:03.000Z"},"disk":{"availableBytes":151514055393,"totalBytes":222157357056},"memoryBackground":\#(detail),"generatedAt":\#(at(0))}}"#
    }
    static func healthStatus(_ health: ManageDemoHealth) -> String {
        let normal = serverStatus(.normal)
        return switch health {
        case .normal: normal
        case .modelDown: serverStatusModelDown
        case .recallPickSlow:
            normal.replacingOccurrences(
                of: #"{"name":"judgment","required":false,"status":"healthy","reasonCode":null}"#,
                with: #"{"name":"judgment","required":false,"status":"degraded","reasonCode":"JUDGMENT_TIMED_OUT","affected":["recallPick"]}"#)
        case .processorBusy: normal.replacingOccurrences(of: #""cpuUsedPercent":12.5"#, with: #""cpuUsedPercent":97"#)
        }
    }

    static let serverStatusModelDown = #"{"payload":{"live":true,"ready":true,"status":"degraded","dependencies":[{"name":"sqlite","required":true,"status":"healthy","reasonCode":null},{"name":"model-provider","required":false,"status":"unavailable","reasonCode":"MODEL_SERVICE_REFUSED_403","since":"2026-11-26T07:27:00.000Z","alertedAt":"2026-11-26T07:32:00.000Z"},{"name":"judgment","required":false,"status":"degraded","reasonCode":"JUDGMENT_TIMED_OUT","since":"2026-11-26T07:27:00.000Z","alertedAt":null},{"name":"memory-embedding","required":false,"status":"healthy","reasonCode":null}],"deployment":{"name":"2026-11-26-fiftyfirst","installedAt":"2026-11-26T07:40:00.000Z"},"host":{"cpuCores":4,"cpuUsedPercent":12.5,"loadAverage":1.22,"memoryTotalBytes":25769803776,"memoryAvailableBytes":14318063616,"uptimeSeconds":432000,"serviceStartedAt":"2026-11-26T07:41:03.000Z"},"disk":{"availableBytes":151514055393,"totalBytes":222157357056},"generatedAt":"2026-11-26T08:00:00.000Z"}}"#

    private static let importPreview = #"{"payload":{"files":[{"name":"MEMORY.md","state":"read","found":4}],"found":4,"items":[{"contentRef":"demo-a","text":"每天早上跑步","from":"MEMORY.md · User Profile","category":"preference","subCategory":null,"flag":null,"selectable":true,"checked":true},{"contentRef":"demo-b","text":"对花生过敏","from":"MEMORY.md · User Profile","category":"health","subCategory":null,"flag":"duplicate","selectable":false,"checked":false},{"contentRef":"demo-c","text":"周五下午和田中开会","from":"MEMORY.md · User Profile","category":"event","subCategory":null,"flag":"similar","selectable":true,"checked":false},{"contentRef":"demo-d","text":"用 pnpm 而不是 npm","from":"MEMORY.md · General Tips","category":"project","subCategory":"Codex","flag":"coding","selectable":true,"checked":false}]}}"#

    private static var memories: String {
        let items = [
            memory("m9", ("rule", nil), "回答先给结论，再说理由", inference: false, recordedAt: "2026-10-20T03:00:00Z", lastUsedAt: nil, quote: "以后回答我都先给结论，再说理由"),
            memory("m8", ("preference", "出行"), "出差安排的习惯：去大阪、名古屋这类三小时以内的城市坐新干线，不坐飞机；车票订早上八点前后出发的那一班，座位要靠窗，带插座的车厢优先。酒店选离会场步行十分钟以内的商务酒店，不要胶囊旅馆，也不要需要和别人共用浴室的地方；一晚预算控制在一万五千日元以内，超过了先问他。如果会议在下午，前一天晚上不提前过去，当天早上出发就行；如果会议在上午十点前，就前一天晚上入住。如果同一周有两次出差，中间那天不要再排别的会，留给他整理材料和休息。回程尽量当天回来，除非最后一个会结束已经过了晚上八点。出差期间的晚饭不用安排，他自己解决，但要提前查好酒店附近有没有营业到很晚的拉面店。要是新干线因为天气停运，直接改订第二天最早的一班，再告诉他。所有车票和酒店确认邮件都转到他的工作邮箱，同时在日历上建一个包含车次、座位号和酒店地址的事件。每次出差回来的第二天上午提醒他报销，报销截止是每月二十五号，过了就要等下个月。", inference: false, recordedAt: "2026-11-11T03:00:00Z", lastUsedAt: "2026-11-14T00:30:00Z", quote: "出差都照这个来"),
            memory("m1", ("preference", "出行"), "从家走到车站约 18 分钟", inference: true, recordedAt: "2026-11-10T01:00:00Z", lastUsedAt: "2026-11-12T01:20:00Z", quote: nil),
            memory("m5", ("preference", "出行"), "坐新干线喜欢靠窗", inference: false, recordedAt: "2026-10-30T03:00:00Z", lastUsedAt: nil, quote: "以后都帮我订靠窗的", earlier: ("坐新干线喜欢靠过道", "2026-09-12T03:00:00Z")),
            memory("m2", ("project", nil), "每周五下午和田中有例会", inference: false, recordedAt: "2026-11-03T03:00:00Z", lastUsedAt: "2026-11-07T00:00:00Z", quote: "以后每周五下午都和田中开会"),
            memory("m6", ("project", nil), "第一次给外面的人发邮件先让我看，同事不用", inference: false, recordedAt: "2026-11-08T03:00:00Z", lastUsedAt: nil, quote: "同事就不用问我了"),
            memory("m3", ("health", nil), "对花生过敏", inference: false, recordedAt: "2026-10-21T03:00:00Z", lastUsedAt: "2026-11-05T03:00:00Z", quote: "我花生过敏"),
            memory("m7", ("project", nil), "周三早上去健身房", inference: true, recordedAt: "2026-10-02T03:00:00Z", lastUsedAt: nil, quote: nil, status: "trashed", updatedAt: "2026-11-24T03:00:00Z"),
        ]
        return #"{"payload":{"memories":[\#(items.joined(separator: ","))],"imports":[],"capturePaused":false}}"#
    }

    static let memoryFileBatch = "memory-import-demo"

    static var memoriesFromEverywhere: String {
        let told = "2026-12-07T03:00:00Z"
        let given = "2026-12-13T03:00:00Z"
        let mailed = "2026-12-10T03:00:00Z"
        let items = [
            memory("s1", ("identity", nil), "对花生过敏", inference: false, recordedAt: told, lastUsedAt: nil, quote: "我对花生过敏", origin: .owner),
            memory("s2", ("identity", nil), "住在东京北区", inference: false, recordedAt: given, lastUsedAt: nil, quote: "我住在东京北区", origin: .file, importBatchId: memoryFileBatch),
            memory("s3", ("identity", nil), "周末喜欢在河边跑步", inference: false, recordedAt: given, lastUsedAt: nil, quote: "周末喜欢在河边跑步", origin: .file, importBatchId: memoryFileBatch),
            memory("s4", ("preference", "出行"), "去大阪的航班 12 月 28 日上午 9:40 起飞", inference: false, recordedAt: mailed, lastUsedAt: nil, quote: "出発 12月28日 9:40", origin: .mail),
            memory("s5", ("preference", "出行"), "从家走到车站约 18 分钟", inference: true, recordedAt: mailed, lastUsedAt: nil, quote: nil),
        ]
        let imports = #"{"batchId":"\#(memoryFileBatch)","source":"assistant","itemCount":2,"fileName":"记忆导出.md","createdAt":"\#(given)","undone":false}"#
        let rechecked = #"{"batchId":"recheck:demo","finishedAt":"\#(hoursAgo(3))","undone":false,"items":[{"memoryId":"s1","text":"对花生过敏","origin":"owner"},{"memoryId":"s4","text":"去大阪的航班 12 月 28 日上午 9:40 起飞","origin":"mail"}]}"#
        return #"{"payload":{"memories":[\#(items.joined(separator: ","))],"imports":[\#(imports)],"capturePaused":false,"sourceRechecks":[\#(rechecked)]}}"#
    }

    private static func hoursAgo(_ hours: Int) -> String {
        ISO8601DateFormatter().string(from: Date().addingTimeInterval(TimeInterval(-hours * 3600)))
    }

    static var memoriesWithBatches: String {
        let batches = #"""
        "changeBatches":[
          {"batchId":"cascade:demo","kind":"cascade","finishedAt":"\#(hoursAgo(2))","undone":false,"because":{"text":"12 月搬到新家","trashed":false},"items":[
            {"memoryId":"m5","action":"updated","text":"坐新干线喜欢靠窗","beforeText":"坐新干线喜欢靠过道","undone":false},
            {"memoryId":"m1","action":"updated","text":"从新家走到车站约 8 分钟","beforeText":"从家走到车站约 18 分钟","undone":false},
            {"memoryId":"m2","action":"unsure","text":"每周五下午和田中有例会","beforeText":null,"undone":false}]},
          {"batchId":"dream:demo","kind":"dream","finishedAt":"\#(hoursAgo(30))","undone":false,"items":[
            {"memoryId":"m7","action":"trashed","text":"周三早上去健身房","beforeText":null,"undone":false},
            {"memoryId":"m3","action":"created","text":"对花生过敏","beforeText":null,"undone":false}]}
        ]
        """#
        return String(memories.dropLast(2)) + "," + batches + "}}"
    }

    private static let allowancesGiven = #"""
    {"payload":{"allowances":[
      {"allowanceId":"allowance:a1","allowFor":"always","title":"给 田中 发邮件","operation":"mail.send","recipients":["tanaka@example.co.jp"],"threadId":null,"expiresAt":null,"createdAt":"2026-11-24T03:00:00Z"},
      {"allowanceId":"allowance:a2","allowFor":"days","title":"改日历里的工作日程","operation":"calendar.update","recipients":[],"threadId":null,"threadTitle":null,"expiresAt":"2026-12-02T03:00:00Z","createdAt":"2026-11-25T03:00:00Z"},
      {"allowanceId":"allowance:a3","allowFor":"this_task","title":"在酒店网站上填入住信息","operation":"browser.fill","recipients":[],"threadId":"thread:hotel","threadTitle":"订酒店","expiresAt":null,"createdAt":"2026-11-25T05:00:00Z"}
    ],"allowanceDays":7}}
    """#

    static let roster = #"""
    {"thisDeviceId":"dev_demoPhone000000000000","devices":[
      {"id":"dev_demoPhone000000000000","revision":1,"kind":"iphone","name":"Andy 的 iPhone","releaseChannel":"testflight","status":"active","pairedAt":"2026-11-26T00:00:00Z","lastSeenAt":"2026-11-26T00:00:00Z"},
      {"id":"dev_demoMac00000000000000","revision":3,"kind":"mac","name":"Andy 的 MacBook Air","releaseChannel":"mac_direct","status":"active","pairedAt":"2026-11-26T01:00:00Z","lastSeenAt":"2026-11-26T02:00:00Z","online":true},
      {"id":"dev_demoWatch000000000000","revision":2,"kind":"watch","name":"Apple Watch","releaseChannel":"direct","status":"active","pairedAt":"2026-11-24T00:00:00Z","lastSeenAt":null}
    ]}
    """#
}

private struct DemoDeviceDirectory: DeviceDirectory {
    func roster() async throws -> DeviceRoster {
        try JSONDecoder().decode(DeviceRoster.self, from: Data(ManageDemo.roster.utf8))
    }

    func rename(_ deviceId: String, expectedRevision: Int, name: String) async throws {}

    func revoke(_ deviceId: String, expectedRevision: Int, confirmReason: String?) async throws {}
}

enum ManageDemoDataExport: Equatable, Sendable {
    case none
    case packing(reads: Int)
    case ready
    case failed

    static let exportId = "data-export:AAAAAAAAAAAAAAAAAAAAAA"
    static let packingReads = 3
    static let sizeBytes = 12_582_912
    static let sha256 = "cfadd44a103cbd6d5726fa07b27d7aad2f67ed3930ff96901c486a5beaf7e723"

    var answer: String {
        switch self {
        case .none:
            status("none", exportId: "null")
        case .packing(let reads):
            status("running", progress: #"{"stage":"files","textsRead":\#(reads * 100),"textsTotal":340}"#)
        case .ready:
            status("ready", result: #"{"fileName":"himawari-export-2026-12-22.zip","sizeBytes":\#(Self.sizeBytes),"sha256":"\#(Self.sha256)","messages":1280,"files":340,"actions":52,"memories":120,"rules":4,"withheld":2,"leftOut":1,"expiresAt":"2026-12-23T00:30:00.000Z"}"#)
        case .failed:
            status("failed", failure: #""DATA_EXPORT_DISK_FULL""#)
        }
    }

    private func status(_ state: String, exportId: String = #""data-export:AAAAAAAAAAAAAAAAAAAAAA""#, progress: String = "null", result: String = "null", failure: String = "null") -> String {
        #"{"payload":{"exportId":\#(exportId),"state":"\#(state)","startedAt":null,"finishedAt":null,"failureCode":\#(failure),"progress":\#(progress),"result":\#(result),"generatedAt":"2026-12-22T00:30:00.000Z"}}"#
    }
}

private actor DemoTransport: DeviceTransport {
    let allowances: Bool
    let memories: ManageDemoMemories?
    let batches: Bool
    let sources: Bool
    let developer: Bool
    let health: ManageDemoHealth
    let developerMood: DeveloperDemo.Mood
    let skippedMessages: Bool
    let memoryBackground: ManageDemoMemoryBackground
    private var dataExport: ManageDemoDataExport
    private var chatDeletions: ManageDemoChatDeletions
    private var savedPreferences: JSONValue?

    init(allowances: Bool, memories: ManageDemoMemories? = nil, batches: Bool = false, sources: Bool = false, developer: Bool = true, health: ManageDemoHealth = .normal, developerMood: DeveloperDemo.Mood = .busy, skippedMessages: Bool = true, memoryBackground: ManageDemoMemoryBackground = .normal, dataExport: ManageDemoDataExport = .none, chatDeletions: ManageDemoChatDeletions = ManageDemoChatDeletions()) {
        self.allowances = allowances
        self.memories = memories
        self.batches = batches
        self.sources = sources
        self.developer = developer
        self.health = health
        self.developerMood = developerMood
        self.skippedMessages = skippedMessages
        self.memoryBackground = memoryBackground
        self.dataExport = dataExport
        self.chatDeletions = chatDeletions
    }

    private func deletionAnswer(_ type: String, _ payload: [String: JSONValue]) -> String? {
        chatDeletions.answer(type, payload)
    }

    private func exportAnswer(_ type: String) -> String? {
        switch type {
        case "data.export.start": dataExport = .packing(reads: 0)
        case "data.export.cancel": dataExport = .none
        case "data.export.status.read":
            let shown = dataExport
            if case .packing(let reads) = shown {
                dataExport = reads < ManageDemoDataExport.packingReads ? .packing(reads: reads + 1) : .ready
            }
            return shown.answer
        default: return nil
        }
        return #"{"resultRef":"\#(ManageDemoDataExport.exportId)","replayed":false}"#
    }

    private func preferencesAnswer(_ type: String, payload: JSONValue?) -> Data? {
        if type == "owner.preferences.set", case .object(var fields)? = payload {
            if case .number(let revision)? = fields.removeValue(forKey: "expectedRevision") { fields["revision"] = .number(revision + 1) }
            savedPreferences = .object(fields)
        }
        guard type.hasPrefix("owner.preferences."), let savedPreferences else { return nil }
        return try? JSONEncoder().encode(JSONValue.object(["payload": savedPreferences]))
    }

    nonisolated func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        if path == ManageGateway.challengePath {
            return DeviceResponse(status: 201, body: Data(#"{"challenge":"demo","expiresAt":"2999-01-01T00:00:00Z"}"#.utf8))
        }
        if path == ManageGateway.textPath {
            return DeviceResponse(status: 200, body: Data(#"{"payloadRef":"demo-upload"}"#.utf8))
        }
        let body = (try? JSONDecoder().decode([String: JSONValue].self, from: json)) ?? [:]
        guard case .string(let type)? = body["type"] else { return DeviceResponse(status: 200, body: Data("{}".utf8)) }
        if let answer = await exportAnswer(type) {
            return DeviceResponse(status: 200, body: Data(answer.utf8))
        }
        if case .object(let payload)? = body["payload"], let answer = await deletionAnswer(type, payload) {
            return DeviceResponse(status: 200, body: Data(answer.utf8))
        }
        if let answer = await preferencesAnswer(type, payload: body["payload"]) {
            return DeviceResponse(status: 200, body: answer)
        }
        if type == "developer.screen.read", !developer {
            return DeviceResponse(status: 501, body: Data(#"{"error":{"code":"PORT_OPERATION_NOT_INSTALLED"}}"#.utf8))
        }
        if type == "server.status.read", health != .normal {
            return DeviceResponse(status: 200, body: Data(ManageDemo.healthStatus(health).utf8))
        }
        if type == "server.status.read" {
            return DeviceResponse(status: 200, body: Data(ManageDemo.serverStatus(memoryBackground).utf8))
        }
        if type == "memory.overview.read", let memories {
            return DeviceResponse(status: 200, body: Data(ManageDemo.madeUp(memories).utf8))
        }
        if type == "memory.overview.read", sources {
            return DeviceResponse(status: 200, body: Data(ManageDemo.memoriesFromEverywhere.utf8))
        }
        if type == "memory.overview.read", batches {
            return DeviceResponse(status: 200, body: Data(ManageDemo.memoriesWithBatches.utf8))
        }
        if type == "developer.screen.read", case .object(let payload)? = body["payload"] {
            let screen = payload["screen"].flatMap { if case .string(let name) = $0 { name } else { nil } } ?? "home"
            let target = payload["target"].flatMap { if case .string(let name) = $0 { name } else { nil } }
            return DeviceResponse(status: 200, body: Data(DeveloperDemo.page(screen, target: target, mood: developerMood, skippedMessages: skippedMessages).utf8))
        }
        return DeviceResponse(status: 200, body: Data(ManageDemo.answer(type, allowances: allowances).utf8))
    }
}
@MainActor
public enum FileChangesDemo {
    static let now = Date(timeIntervalSince1970: 1_796_000_000)

    static func page(_ version: Int) -> [String] {
        var lines = ["<!doctype html>", "<html lang=\"zh\">", "<head>", "<meta charset=\"utf-8\">", version == 3 ? "<title>向日葵后院</title>" : "<title>向日葵花园</title>", "<style>", "  body { margin: 0; }", "</style>"]
        lines += (9...37).map { "  drawTile(\($0));" }
        lines += ["const CARDS = [", "  { id: 'bow', name: '弓手', cost: 100 },", "  { id: 'wall', name: '石墙', cost: 50 },"]
        lines += version == 3 ? ["  { id: 'sun', name: '晶能塔', cost: 50 },", "  { id: 'ice', name: '冰塔', cost: 150 },"] : ["  { id: 'sun', name: '向日葵', cost: 50 },"]
        lines += ["];", "", "function start() {"]
        lines += (1...70).map { "  spawnWave(\($0));" }
        lines += ["}", ""]
        if version > 1 { lines += ["// 夜里也能玩", "const night = true;"] }
        lines += ["start();", "</html>"]
        return lines
    }

    static func file(_ id: String, _ name: String, _ kind: OwnerFile.Kind, _ type: String, version: Int, minutesAgo: Double, bytes: Int) -> OwnerFile {
        OwnerFile(fileId: id, threadId: "thread-demo", threadTitle: "做个小游戏", name: name, kind: kind, origin: .generated, mediaType: type, sizeBytes: bytes, version: version, createdAt: now.addingTimeInterval(-minutesAgo * 60))
    }

    static var gardenV3: OwnerFile { file("garden-3", "sunflower-garden.html", .web, "text/html", version: 3, minutesAgo: 5, bytes: text(3).utf8.count) }
    static var gardenV2: OwnerFile { file("garden-2", "sunflower-garden.html", .web, "text/html", version: 2, minutesAgo: 60 * 26, bytes: text(2).utf8.count) }
    static var gardenV1: OwnerFile { file("garden-1", "sunflower-garden.html", .web, "text/html", version: 1, minutesAgo: 60 * 30, bytes: text(1).utf8.count) }
    static var coverV2: OwnerFile { file("cover-2", "cover.png", .image, "image/png", version: 2, minutesAgo: 30, bytes: 2048) }
    static var coverV1: OwnerFile { file("cover-1", "cover.png", .image, "image/png", version: 1, minutesAgo: 90, bytes: 2048) }
    static var logV2: OwnerFile { file("log-2", "travel-log.csv", .data, "text/csv", version: 2, minutesAgo: 12, bytes: 3_400_000) }
    static var logV1: OwnerFile { file("log-1", "travel-log.csv", .data, "text/csv", version: 1, minutesAgo: 70, bytes: 3_100_000) }

    static func text(_ version: Int) -> String { page(version).joined(separator: "\n") + "\n" }

    private static func parts(_ marked: String) -> [OwnerFileDiff.Part] {
        marked.components(separatedBy: "|").enumerated().compactMap { index, piece in
            piece.isEmpty ? nil : OwnerFileDiff.Part(text: piece, changed: index % 2 == 1)
        }
    }

    private static func context(_ old: Int, _ new: Int, _ lines: [String]) -> OwnerFileDiff.Line {
        let text = lines[new - 1]
        return OwnerFileDiff.Line(change: .context, oldNumber: old, newNumber: new, parts: text.isEmpty ? [] : [.init(text: text, changed: false)])
    }

    private static func removed(_ old: Int, _ marked: String) -> OwnerFileDiff.Line {
        OwnerFileDiff.Line(change: .removed, oldNumber: old, newNumber: nil, parts: parts(marked))
    }

    private static func added(_ new: Int, _ marked: String) -> OwnerFileDiff.Line {
        OwnerFileDiff.Line(change: .added, oldNumber: nil, newNumber: new, parts: parts(marked))
    }

    private static func roundHunks(_ after: [String]) -> [OwnerFileDiff.Hunk] {
        [
            OwnerFileDiff.Hunk(oldStart: 2, oldLines: 7, newStart: 2, newLines: 7, lines: [
                context(2, 2, after), context(3, 3, after), context(4, 4, after),
                removed(5, "<title>向日葵|花园|</title>"), added(5, "<title>向日葵|后院|</title>"),
                context(6, 6, after), context(7, 7, after), context(8, 8, after),
            ]),
            OwnerFileDiff.Hunk(oldStart: 38, oldLines: 7, newStart: 38, newLines: 8, lines: [
                context(38, 38, after), context(39, 39, after), context(40, 40, after),
                removed(41, "  { id: 'sun', name: '|向日葵|', cost: 50 },"),
                added(41, "  { id: 'sun', name: '|晶能塔|', cost: 50 },"),
                added(42, "  { id: 'ice', name: '冰塔', cost: 150 },"),
                context(42, 43, after), context(43, 44, after), context(44, 45, after),
            ]),
        ]
    }

    private static func nightHunk(_ after: [String], shift: Int) -> OwnerFileDiff.Hunk {
        OwnerFileDiff.Hunk(oldStart: 114, oldLines: 5, newStart: 114 + shift, newLines: 7, lines: [
            context(114, 114 + shift, after), context(115, 115 + shift, after), context(116, 116 + shift, after),
            added(117 + shift, "// 夜里也能玩"), added(118 + shift, "const night = true;"),
            context(117, 119 + shift, after), context(118, 120 + shift, after),
        ])
    }

    public static let heldApprovalId = "apr_demo_held"
    static let heldLines = ["<!doctype html>", "<html lang=\"zh\">", "<head>", "<title>植物大战僵尸</title>", "</head>", "<body>", "<canvas id=\"yard\"></canvas>", "<script src=\"game.js\"></script>", "</body>", "</html>"]
    static var pvz: OwnerFile { file("pvz-2", "plants-vs-zombies.html", .web, "text/html", version: 2, minutesAgo: 60 * 6, bytes: heldLines.joined(separator: "\n").utf8.count) }

    public static func heldStore() -> OwnerFilesStore {
        let lines = [
            context(1, 1, heldLines), context(2, 2, heldLines), context(3, 3, heldLines),
            removed(4, "<title>|植物大战僵尸|</title>"), added(4, "<title>|守卫花园|</title>"),
            context(5, 5, heldLines), context(6, 6, heldLines), context(7, 7, heldLines),
        ]
        let held = HeldFileChange(approvalRequestId: heldApprovalId, change: .modified, state: "pending", current: pvz, proposedSizeBytes: pvz.sizeBytes, expiresAt: now.addingTimeInterval(86_400), kind: .lines, added: 1, removed: 1, beforeLineCount: heldLines.count, afterLineCount: heldLines.count, hunks: [OwnerFileDiff.Hunk(oldStart: 1, oldLines: 7, newStart: 1, newLines: 7, lines: lines)])
        return OwnerFilesStore(files: [pvz], contents: [pvz.fileId: Data(heldLines.joined(separator: "\n").utf8)], held: [heldApprovalId: held])
    }

    static let keptInDemo = "design/cover-2.png"

    public static func heldDeletionStore(losing: Bool) -> OwnerFilesStore {
        let first = file("old-cover-1", "cover-1.png", .image, "image/png", version: 1, minutesAgo: 60 * 24 * 12, bytes: 2048)
        let second = file("old-cover-2", "cover-2.png", .image, "image/png", version: 1, minutesAgo: 60 * 24 * 12, bytes: 2048)
        let held = HeldFileChange(
            approvalRequestId: "apr_demo_delete", change: .deleted, state: "pending", current: first, proposedSizeBytes: nil, expiresAt: now.addingTimeInterval(86_400),
            kind: .sideBySide, added: 0, removed: 0, beforeLineCount: 0, afterLineCount: 0, hunks: [],
            files: [
                HeldFile(path: "design/cover-1.png", state: "pending", recoverable: true, current: first),
                HeldFile(path: keptInDemo, state: "pending", recoverable: !losing, current: second),
            ]
        )
        return OwnerFilesStore(files: [first, second], contents: [first.fileId: picture(sun: true), second.fileId: picture(sun: false)], held: [held.approvalRequestId: held])
    }

    public static func noteDoneActions() -> DoneActionsStore {
        DoneActionsStore.demo()
    }

    public static func store() -> OwnerFilesStore {
        let v3 = page(3)
        let v2 = page(2)
        let round = OwnerFileDiff(fileId: gardenV3.fileId, after: gardenV3, before: gardenV2, kind: .lines, added: 3, removed: 2, beforeLineCount: v2.count, afterLineCount: v3.count, hunks: roundHunks(v3))
        let earliest = OwnerFileDiff(fileId: gardenV3.fileId, after: gardenV3, before: gardenV1, kind: .lines, added: 5, removed: 2, beforeLineCount: page(1).count, afterLineCount: v3.count, hunks: roundHunks(v3) + [nightHunk(v3, shift: 1)])
        let second = OwnerFileDiff(fileId: gardenV2.fileId, after: gardenV2, before: gardenV1, kind: .lines, added: 2, removed: 0, beforeLineCount: page(1).count, afterLineCount: v2.count, hunks: [nightHunk(v2, shift: 0)])
        let cover = OwnerFileDiff(fileId: coverV2.fileId, after: coverV2, before: coverV1, kind: .sideBySide, added: 0, removed: 0, beforeLineCount: 0, afterLineCount: 0, hunks: [])
        let log = OwnerFileDiff(fileId: logV2.fileId, after: logV2, before: logV1, kind: .tooLarge, added: 0, removed: 0, beforeLineCount: 0, afterLineCount: 0, hunks: [])
        return OwnerFilesStore(
            files: [gardenV3, gardenV2, gardenV1, coverV2, coverV1, logV2, logV1],
            diffs: [
                gardenV3.fileId: round,
                "\(gardenV3.fileId)|\(gardenV2.fileId)": round,
                "\(gardenV3.fileId)|\(gardenV1.fileId)": earliest,
                "\(gardenV2.fileId)|\(gardenV1.fileId)": second,
                coverV2.fileId: cover,
                logV2.fileId: log,
            ],
            contents: [
                gardenV3.fileId: Data(text(3).utf8),
                gardenV2.fileId: Data(text(2).utf8),
                coverV1.fileId: picture(sun: false),
                coverV2.fileId: picture(sun: true),
            ]
        )
    }

    static func picture(sun: Bool) -> Data {
        let view = Circle()
            .fill(sun ? DesignTokens.Colors.muted.color : DesignTokens.Colors.success.color)
            .padding(DesignTokens.Size.pagePaddingX * (sun ? 2 : 5))
            .background(sun ? DesignTokens.Colors.fill2.color : DesignTokens.Colors.successRing.color)
            .frame(width: DesignTokens.Size.bubbleMaxWidth, height: DesignTokens.Size.bubbleMaxWidth)
        return DemoPicture.png(view)
    }
}

@MainActor
enum DemoPicture {
    static func png(_ view: some View) -> Data {
        let renderer = ImageRenderer(content: view)
        renderer.scale = 2
        #if os(iOS)
        return renderer.uiImage?.pngData() ?? Data()
        #elseif os(macOS)
        guard let image = renderer.cgImage else { return Data() }
        return NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]) ?? Data()
        #endif
    }
}
#endif
