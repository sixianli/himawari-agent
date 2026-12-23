#if DEBUG
import Foundation
import HimawariCore
import HimawariDesign
import SwiftUI

public enum ManageDemoScreen: String, CaseIterable, Sendable {
    case memory = "05-memory"
    case memoryDetail = "06-memory-detail"
    case memoryEdit = "18-memory-more-1-edit"
    case ruleDetail = "18-memory-more-3-rule-detail"
    case deviceAbilities = "19-settings-more-1-abilities"
    case her = "next-3-her"
    case herApprovals = "next-3-her-approvals"
    case herPersonalization = "next-3-her-personalization"
    case herVoice = "next-3-her-voice"
    case herDataAndApps = "next-3-her-data"
    case herYourData = "next-3-her-your-data"
    case herDevices = "next-3-her-devices"
    case herNotifications = "next-3-her-notifications"
    case herAllowances = "next-3-her-allowances"
    case herAllowancesEmpty = "next-3-her-allowances-empty"
    case memoryVersions = "next-4-memory-versions"
    case memoryTrash = "next-4-memory-trash"
    case memoryTidyUps = "next-13-memory-tidy-ups"
    case memoryBatch = "next-13-memory-batch"
    case herAbout = "next-6-her-about"
    case herTimers = "next-9-timers"
    case herTimersEmpty = "next-9-timers-empty"
    case herTimersReminders = "next-9-timers-reminders"
    case herTimerRecurring = "next-9-timer-recurring"
    case herTimerReminder = "next-9-timer-reminder"
    case herTimerPaused = "next-9-timer-paused"
    case herTimerCondition = "next-9-timer-condition"
    case herTimersConditionDone = "next-9-timers-condition-done"
    case herNoTimers = "next-9-her-no-timers"
    case herName = "next-10-her-name"
    case herModel = "next-10-her-model"
    case herTransfer = "next-10-her-transfer"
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
    case herDeveloperEvals = "next-14-her-developer-evals"
    case herDeveloperFeature = "next-14-her-developer-feature"
    case herAppearance = "next-14-her-appearance"
    case herBubbleColor = "next-14-her-bubble-color"
    case herFiles = "next-15-her-files"
    case herDoneActions = "next-16-done-actions"
    case herDoneActionsEmpty = "next-16-done-actions-empty"
    case herDoneActionUndo = "next-16-done-action-undo"
    case herDoneActionTry = "next-16-done-action-try"
    case herDoneActionSent = "next-16-done-action-sent"
    case herDoneActionChanged = "next-16-done-action-changed"
    case herDoneActionBatch = "next-16-done-action-batch"
    case herDoneActionMemory = "next-16-done-action-memory"
    case herDoneActionFile = "next-18-done-action-file"
    case herServerStatusMemoryStopped = "next-17-her-server-status-memory-stopped"
    case herMemoryBackground = "next-17-memory-background"
    case herMemoryBackgroundBacklog = "next-17-memory-background-backlog"
    case herMemoryBackgroundRetry = "next-17-memory-background-retry"
    case herMemoryBackgroundStopped = "next-17-memory-background-stopped"
    case herFileVersions = "next-18-her-file-versions"
    case herFileChanges = "next-18-her-file-changes"
    case herFileChangesImage = "next-18-her-file-changes-image"
    case herFileChangesTooLarge = "next-18-her-file-changes-too-large"
}

public enum ManageDemoMemoryBackground: Sendable {
    case normal
    case backlog
    case retry
    case stopped
}

public struct ManageDemoView: View {
    let screen: ManageDemoScreen

    public init(_ screen: ManageDemoScreen) {
        self.screen = screen
    }

    public var body: some View {
        switch screen {
        case .memory:
            NavigationStack { MemoryRootView(store: ManageDemo.memoryStore()) }
        case .memoryDetail:
            NavigationStack { MemoryRootView(store: ManageDemo.memoryStore(), opening: .memory("m8")) }
        case .memoryEdit:
            NavigationStack { MemoryRootView(store: ManageDemo.memoryStore(), opening: .edit("m5")) }
        case .ruleDetail:
            NavigationStack { MemoryRootView(store: ManageDemo.memoryStore(), opening: .rule("r1")) }
        case .deviceAbilities:
            her([.devices, .device(ManageDemo.phoneId)])
        case .her:
            her([])
        case .herApprovals:
            her([.approvals])
        case .herPersonalization:
            her([.personalization], personal: true)
        case .herVoice:
            her([.voice])
        case .herDataAndApps:
            her([.dataAndApps])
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
        case .herAllowancesEmpty:
            her([.allowances], allowances: false)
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
        case .herTimers:
            her([.timers])
        case .herTimersEmpty:
            her([.timers], timers: .demo([]))
        case .herTimersReminders:
            her([.timers], timers: .demo(TimersStore.demoTimers().filter { $0.kind == .reminder }))
        case .herTimerRecurring:
            her([.timers, .timer(TimersStore.demoNewsId)])
        case .herTimerReminder:
            her([.timers, .timer(TimersStore.demoRentId)])
        case .herTimerPaused:
            her([.timers, .timer(TimersStore.demoTanakaId)])
        case .herTimerCondition:
            her([.timers, .timer(TimersStore.demoFareId)])
        case .herTimersConditionDone:
            her([.timers], timers: .demo(TimersStore.demoTimers().filter { $0.kind == .condition && !$0.isShown }))
        case .herNoTimers:
            her([], timers: TimersStore(timers: nil))
        case .herName:
            her([.personalization, .name], personal: true)
        case .herModel:
            her([.personalization, .model], personal: true)
        case .herTransfer:
            her([.yourData, .importData])
        case .herImportPreview:
            her([.yourData, .importData, .importPreview], memoryImport: ManageDemo.previewedImport())
        case .herServerStatus:
            her([.developer, .serverStatus])
        case .herServerStatusModelDown:
            her([.developer, .serverStatus], modelDown: true)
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
        case .herDeveloperEvals:
            her([.developer, .developerScreen(DeveloperRoute(screen: "evals"))])
        case .herDeveloperFeature:
            her([.developer, .developerScreen(DeveloperRoute(screen: "feature", target: "apps"))])
        case .herAppearance:
            her([.personalization, .appearance], personal: true)
        case .herBubbleColor:
            her([.personalization, .bubbleColor], personal: true)
        case .herFiles:
            her([.files], fileStore: ManageDemo.latestFilesStore())
        case .herDoneActions:
            her([.doneActions], fileStore: FileChangesDemo.store())
        case .herDoneActionsEmpty:
            her([.doneActions], doneActions: .demo([]))
        case .herDoneActionUndo:
            her([.doneActions, .doneAction(DoneActionsStore.demoReminderId)])
        case .herDoneActionTry:
            her([.doneActions, .doneAction(DoneActionsStore.demoIssueId)])
        case .herDoneActionSent:
            her([.doneActions, .doneAction(DoneActionsStore.demoMailId)])
        case .herDoneActionChanged:
            her([.doneActions, .doneAction(DoneActionsStore.demoRuleId)])
        case .herDoneActionBatch:
            her([.doneActions, .doneActionBatch(DoneActionsStore.demoTidyRunId)])
        case .herDoneActionMemory:
            her([.doneActions, .doneAction(DoneActionsStore.demoMemoryUpdateId)])
        case .herDoneActionFile:
            her([.doneActions, .doneActionFile(DoneActionsStore.demoFileId)], fileStore: FileChangesDemo.store())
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

    private func her(_ path: [HerPage.Page], allowances: Bool = true, timers: TimersStore = .demo(), doneActions: DoneActionsStore = .demo(), memoryImport: MemoryImportStore? = nil, personal: Bool = false, developer: Bool = true, fileStore: OwnerFilesStore? = nil, modelDown: Bool = false, skippedMessages: Bool = true, memoryBackground: ManageDemoMemoryBackground = .normal) -> some View {
        HerPage(
            settings: ManageDemo.settingsStore(),
            memory: ManageDemo.memoryStore(allowances: allowances),
            quietHours: QuietHoursStore(gateway: ManageDemo.gateway()),
            timers: timers,
            doneActions: doneActions,
            personal: personal ? ManageDemo.personalStore() : nil,
            files: fileStore ?? OwnerFilesStore(files: []),
            gateway: ManageDemo.gateway(developer: developer, modelDown: modelDown, skippedMessages: skippedMessages, memoryBackground: memoryBackground),
            memoryImport: memoryImport,
            listening: DemoListening(),
            actions: .demo(),
            messageOpener: { _, _ in {} },
            path: path
        )
    }
}

@MainActor
public enum ManageBench {
    public static func memoryPage(count: Int) -> some View {
        NavigationStack { MemoryRootView(store: MemoryStore(gateway: ManageDemo.gateway(memoryCount: count))) }
    }

    public static func modelPage(count: Int) -> some View {
        NavigationStack { ModelPage(store: benchModelStore(count: count)) {} }
    }

    private static func benchModelStore(count: Int) -> PersonalStore {
        let tiers: [ChatModel.PriceTier] = [.low, .mid, .high]
        let options = (0..<count).map { index in
            ChatModel(
                ref: "bench-\(index)", name: "Bench Model \(index) Flash", provider: "magpie", thinkingLevels: ["off", "high"],
                price: .init(input: 0.15, output: 0.6), priceTier: tiers[index % tiers.count]
            )
        }
        return PersonalStore(
            gateway: ManageDemo.gateway(),
            preferences: OwnerPreferences(name: "Andy", modelRef: "bench-0", thinkingLevel: "high", revision: 1),
            models: ChatModels(defaultRef: "bench-0", options: options)
        )
    }

    public static func herPage() -> some View {
        ManageDemoView(.her)
    }
}

@MainActor
final class DemoListening: HerListening {
    let hasVoiceprint = true
    let isListening = false
    func deleteVoiceprint() {}
    func stop() {}
}

extension DoneActionsStore {
    static let demoCalendarId = "action-calendar"
    static let demoIssueId = "action-issue"
    static let demoMailId = "action-mail"
    static let demoRuleId = "action-rule"
    static let demoTidyRunId = "run-tidy"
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
            DoneAction(entryId: demoMemoryUpdateId, threadId: "thread-move", threadTitle: "搬家的事", tool: "memory_update", detail: detail("改一条记忆", "Update a memory", "記憶を更新"), state: .done, undo: .available, basis: .rule, createdAt: at(days: 0, 8, 30), settledAt: at(days: 0, 8, 30), runId: "run-move", name: detail("改了的记忆", "Changed memory", "変更した記憶"), thing: DoneAction.Thing(text: same("2027 年 1 月搬到东京"), before: same("12 月搬到东京")), source: DoneAction.Source(label: chat, at: at(days: 0, 8, 29)), reason: said("我下个月搬到东京"), undoAction: DoneAction.UndoAction(label: detail("改回原来的样子", "Change it back", "元に戻す"), destructive: false, done: detail("已改回原来的样子", "Changed back", "元に戻しました"))),
            DoneAction(entryId: demoRuleId, threadId: "thread-mail-rules", threadTitle: "整理邮件提醒", tool: "owner_rule_set", detail: detail("立规则", "Set a rule", "ルールを決める"), title: "立了规则“扣款邮件一律提醒”", state: .done, undo: .changed, basis: .approved, createdAt: at(days: -1, 21, 7), settledAt: at(days: -1, 21, 7), name: detail("规则", "Rule", "ルール"), thing: DoneAction.Thing(text: same("扣款邮件一律提醒")), source: DoneAction.Source(label: chat, at: at(days: -1, 21, 6)), reason: said("以后扣款的邮件都提醒我"), grant: approved),
            DoneAction(entryId: "action-reminder", threadId: "thread-weekly", threadTitle: "周报", tool: "reminder_create", detail: detail("设提醒", "Set a reminder", "リマインダーを設定"), title: "设了提醒“交周报”", state: .done, undo: .undone, basis: .approved, createdAt: at(days: -1, 18, 20), settledAt: at(days: -1, 18, 20), undoneAt: at(days: -1, 18, 25), name: detail("提醒", "Reminder", "リマインダー"), thing: DoneAction.Thing(text: same("交周报"), facts: [DoneAction.Fact(label: detail("提醒时间", "Remind at", "通知日時"), at: at(days: 3, 17))], live: false), source: DoneAction.Source(label: chat, at: at(days: -1, 18, 19)), reason: said("周五下午五点提醒我交周报"), grant: approved, undoAction: DoneAction.UndoAction(label: detail("删除这个提醒", "Delete this reminder", "このリマインダーを削除"), destructive: true, done: detail("已删除，到时不会再提醒你", "Deleted. You won't be reminded", "削除しました。通知されません"))),
            DoneAction(entryId: demoMailId, threadId: "thread-quote", threadTitle: "回田中的报价", tool: "mail_send", detail: detail("发邮件", "Send mail", "メールを送る"), title: "给田中发了信“报价单”", preview: "田中さん、お世話になっております。報価单を添付いたしました。", state: .done, undo: .none, basis: .approved, createdAt: at(days: -1, 11, 2), settledAt: at(days: -1, 11, 2), name: detail("发出的邮件", "Sent mail", "送ったメール"), thing: DoneAction.Thing(text: same("田中さん、お世話になっております。報価单を添付いたしました。"), facts: [DoneAction.Fact(label: detail("收件人", "To", "宛先"), value: same("田中")), DoneAction.Fact(label: detail("主题", "Subject", "件名"), value: same("报价单"))]), source: DoneAction.Source(label: chat, at: at(days: -1, 11, 1)), reason: said("把报价单回给田中"), grant: approved),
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
            OwnerTimer(timerId: demoNewsId, kind: .recurring, title: "AI 新闻简报", task: "每天早上整理 AI 新闻，挑三条最重要的，每条两句话说清楚。只看英文一手来源。", ownerWords: "- 以后每天早上给我看看 AI 新闻\n- 只要英文的一手来源\n- 别超过三条\n- 每条两句话就够了\n- 周末也要", schedule: "每天 8:00", createdBy: .agreed, nextAt: at(days: 1, 8), lastAt: at(days: 0, 8), runCount: 12, spentMicros: 61_000, runBudgetMicros: 20_000, lastResult: OwnerTimer.LastResult(text: "挑了三条：一家实验室发了新的开源模型；一份报告说推理成本半年降了一半；一个编程助手加了后台运行。", at: at(days: 0, 8, 2)), createdAt: at(days: -13, 21)),
            OwnerTimer(timerId: "timer-week", kind: .recurring, title: "周报草稿", task: "每周五晚上把这周的事整理成周报草稿", schedule: "每周五 21:00", createdBy: .owner, nextAt: at(days: 3, 21), runCount: 2, spentMicros: 4_000, runBudgetMicros: 30_000, createdAt: at(days: -15, 20)),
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
        func file(_ id: String, _ name: String, _ kind: OwnerFile.Kind, _ type: String, version: Int, minutesAgo: Double) -> OwnerFile {
            OwnerFile(fileId: id, threadId: "thread-demo", threadTitle: nil, name: name, kind: kind, origin: .generated, mediaType: type, sizeBytes: 2048, version: version, createdAt: now.addingTimeInterval(-minutesAgo * 60))
        }
        return [
            file("f-peashooter-2", "peashooter.html", .web, "text/html", version: 2, minutesAgo: 5),
            file("f-beihai-ride-1", "北海骑行攻略.md", .document, "text/markdown", version: 1, minutesAgo: 20),
            file("f-beihai-6", "beihai_pdf_v2.py", .code, "text/x-python", version: 6, minutesAgo: 40),
            file("f-cover-1", "封面.png", .image, "image/png", version: 1, minutesAgo: 60),
            file("f-notes-1", "notes.txt", .document, "text/plain", version: 1, minutesAgo: 90),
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

    @MainActor static func latestFilesStore() -> OwnerFilesStore {
        OwnerFilesStore(files: latestFiles(), contents: [
            "f-beihai-ride-1": Data(rideGuide.utf8),
            "f-peashooter-2": Data("<!DOCTYPE html><html><head><meta charset=\"utf-8\"><title>豌豆射手</title></head><body><h1>豌豆射手</h1><p>点草地种下一棵。</p></body></html>".utf8),
            "f-cover-1": FileChangesDemo.picture(sun: true),
            "f-notes-1": Data("周五前把骑行路线发给大家。\n".utf8),
        ])
    }

    static let phoneId = "dev_demoPhone000000000000"
    @MainActor static func memoryStore(allowances: Bool = true, batches: Bool = false) -> MemoryStore {
        MemoryStore(gateway: gateway(allowances: allowances, batches: batches))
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

    @MainActor static func personalStore() -> PersonalStore {
        PersonalStore(
            gateway: gateway(),
            preferences: OwnerPreferences(name: "Andy", modelRef: "deepseek-flash", thinkingLevel: "high", revision: 3),
            models: ChatModels(defaultRef: "magpie-main", options: [
                ChatModel(ref: "magpie-main", name: "himawari-main", provider: "magpie", thinkingLevels: ["off", "low", "medium", "high"], automatic: true),
                ChatModel(ref: "deepseek-flash", name: "DeepSeek V4.1 Flash", provider: "magpie", thinkingLevels: ["off", "high"], price: .init(input: 0.1, output: 0.4), priceTier: .low),
                ChatModel(ref: "glm-flash", name: "GLM 5.3 Flash", provider: "magpie", thinkingLevels: ["off", "high"], price: .init(input: 0.2, output: 0.8), priceTier: .mid),
                ChatModel(ref: "minimax", name: "MiniMax M3", provider: "magpie", thinkingLevels: ["off"], price: .init(input: 0.4, output: 1.6), priceTier: .high),
            ])
        )
    }

    static func gateway(allowances: Bool = true, memoryCount: Int? = nil, batches: Bool = false, developer: Bool = true, modelDown: Bool = false, skippedMessages: Bool = true, memoryBackground: ManageDemoMemoryBackground = .normal) -> ManageGateway {
        ManageGateway(transport: DemoTransport(allowances: allowances, memoryCount: memoryCount, batches: batches, developer: developer, modelDown: modelDown, skippedMessages: skippedMessages, memoryBackground: memoryBackground), makeIdentifier: { UUID().uuidString })
    }

    static func manyMemories(_ count: Int) -> String {
        let groups = ["工具使用", "目标", "作息", "出行", "工作", "身体", "饮食", "家人"]
        let sentences = [
            "主人不希望 Himawari 在查天气时用大手町的数据代替他所在地的天气，要求按他实际所在的北区一带查询。",
            "主人要求 Himawari 写一篇长文并发到他的邮箱，完成后还要求帮他订一张去大阪的机票。",
            "主人计划在 2026 年 12 月 3 日 23:30 前躺下睡觉，并希望在此之前收到提醒做准备。",
            "对花生过敏",
            "坐新干线喜欢靠窗",
        ]
        let items = (0..<count).map { index in
            memory(
                "bench-\(index)", groups[index % groups.count], sentences[index % sentences.count],
                inference: index % 3 == 0, recordedAt: "2026-11-10T01:00:00Z", lastUsedAt: nil, quote: nil
            )
        }
        return #"{"payload":{"memories":[\#(items.joined(separator: ","))],"imports":[],"capturePaused":false}}"#
    }

    static func answer(_ type: String, allowances: Bool) -> String {
        switch type {
        case "memory.overview.read": memories
        case "memory.search.read": searchHits
        case "memory.rules.read": allowances ? rules : #"{"payload":{"rules":[],"allowances":[],"allowanceDays":7}}"#
        case "server.status.read": serverStatus(.normal)
        case "memory.import.preview.read": importPreview
        case "quiet_hours.read": #"{"payload":{"version":"v1","editable":true,"enabled":true,"start":"23:00","end":"07:00","classes":["scheduled_reminder","run_result","mail_reminder","her_words"],"rules":[{"ruleId":"rule-quiet","summary":"晚上 11 点到早上 7 点别推"}]}}"#
        default: "{}"
        }
    }

    static let searchHits = #"{"payload":{"query":"过敏","results":[{"kind":"memory","memoryId":"m3","ruleId":null,"text":"对花生过敏","category":"health","tentative":false,"updatedAt":"2026-10-21T03:00:00Z"},{"kind":"rule","memoryId":"m6","ruleId":"r1","text":"给没发过邮件的人发信，先问我","category":"rule","tentative":false,"updatedAt":"2026-10-20T03:00:00Z"}],"generatedAt":"2026-11-26T03:00:00Z"}}"#

    private static func memory(
        _ id: String, _ group: String, _ text: String, inference: Bool, recordedAt: String, lastUsedAt: String?, quote: String?,
        status: String = "active", updatedAt: String? = nil, earlier: (text: String, at: String)? = nil
    ) -> String {
        let used = lastUsedAt.map { #""\#($0)""# } ?? "null"
        let quoted = quote.map { #""\#($0)""# } ?? "null"
        let older = earlier.map { #"{"historyId":2,"kind":"created","text":"\#($0.text)","quote":null,"sourceThreadId":null,"sourceDeleted":false,"at":"\#($0.at)"},"# } ?? ""
        return #"""
        {"memoryId":"\#(id)","revision":1,"text":"\#(text)","inference":\#(inference),"sourceThreadId":null,"sourceRefs":[],"category":"other","subCategory":"\#(group)","status":"\#(status)","recordedAt":"\#(recordedAt)","updatedAt":"\#(updatedAt ?? recordedAt)","lastUsedAt":\#(used),"importBatchId":null,"history":[\#(older){"historyId":1,"kind":"created","text":"\#(text)","quote":\#(quoted),"sourceThreadId":null,"sourceDeleted":false,"at":"\#(recordedAt)"}]}
        """#
    }

    static let developerHome = #"""
    {"payload":{"screen":"home","target":null,"title":"开发者","range":{"from":1764658800000,"to":1765263600000},"blocks":[{"kind":"card","rows":[{"title":"App","titleTone":"ink","detail":null,"detailTone":"sub","value":"滚动掉帧 7.5 ms/s · 卡死 2 次","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":{"screen":"app","target":null}},{"title":"服务器","titleTone":"ink","detail":null,"detailTone":"sub","value":"正常 · 2026.1209.6","valueTone":"sub","swatch":null,"spark":null,"open":{"screen":"server","target":null}},{"title":"模型服务","titleTone":"ink","detail":null,"detailTone":"sub","value":"正常","valueTone":"sub","swatch":null,"spark":null,"open":{"screen":"model","target":null}},{"title":"记忆整理","titleTone":"ink","detail":null,"detailTone":"sub","value":"跳过 1 条消息","valueTone":"red","swatch":null,"spark":null,"open":{"screen":"memory","target":null},"reveal":null}]},{"kind":"section","title":"要处理 4"},{"kind":"card","rows":[{"title":"失败","titleTone":"ink","detail":null,"detailTone":"sub","value":"2 / 46 轮","valueTone":"red","swatch":null,"spark":{"values":[0,1,0,0,0,1,0,0],"ticks":[0.3,0.62,0.9]},"open":{"screen":"failed","target":null}},{"title":"对话 10 秒内出字","titleTone":"ink","detail":null,"detailTone":"sub","value":"20%","valueTone":"red","swatch":null,"spark":{"values":[0.25,null,0.1,0.3,0.2,0.15,0.2,0.25],"ticks":[0.3,0.62,0.9]},"open":{"screen":"ttft","target":null}},{"title":"评测退步","titleTone":"ink","detail":null,"detailTone":"sub","value":"1 套","valueTone":"red","swatch":null,"spark":null,"open":{"screen":"evals","target":null}},{"title":"缓存命中率","titleTone":"ink","detail":"可以避免的重算 $0.67","detailTone":"red","value":"77%","valueTone":"red","swatch":null,"spark":{"values":[0.7,0.8,0.75,0.82,0.79,0.74,0.77,0.78],"ticks":[0.3,0.62,0.9]},"open":{"screen":"cache","target":null}}]},{"kind":"section","title":"正常"},{"kind":"card","rows":[{"title":"工具出错","titleTone":"ink","detail":null,"detailTone":"sub","value":"3 / 212 次","valueTone":"ink","swatch":null,"spark":null,"open":{"screen":"tools","target":null}},{"title":"你叫停或拒绝","titleTone":"ink","detail":null,"detailTone":"sub","value":"1 / 30 轮","valueTone":"ink","swatch":null,"spark":null,"open":{"screen":"quality","target":null}},{"title":"本月花费","titleTone":"ink","detail":null,"detailTone":"sub","value":"$41.20 / $155","valueTone":"ink","swatch":null,"spark":{"values":[4100000.0,5200000.0,3800000.0,6000000.0,4400000.0,5100000.0,6300000.0,6300000.0],"ticks":[0.3,0.62,0.9]},"open":{"screen":"money","target":null}}]},{"kind":"section","title":"功能"},{"kind":"card","rows":[{"title":"长期记忆","titleTone":"ink","detail":"评测漏掉","detailTone":"sub","value":"2 / 3","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":{"screen":"feature","target":"memory"},"reveal":null},{"title":"接应用办事","titleTone":"ink","detail":"工具失败率","detailTone":"sub","value":"—","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":{"screen":"feature","target":"apps"},"reveal":null},{"title":"主动","titleTone":"ink","detail":"提案被拒或没理","detailTone":"sub","value":"100%","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":{"screen":"feature","target":"proactive"},"reveal":null},{"title":"拆任务","titleTone":"ink","detail":"子任务失败","detailTone":"sub","value":"1 次","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":{"screen":"feature","target":"tasks"},"reveal":null}]},{"kind":"section","title":"轮次"},{"kind":"card","rows":[{"title":"所有轮次","titleTone":"ink","detail":null,"detailTone":"sub","value":"46","valueTone":"sub","swatch":null,"spark":null,"open":{"screen":"runs","target":"all"}}]}]}}
    """#

    static func developerScreen(_ screen: String, target: String?, skippedMessages: Bool = true) -> String {
        switch screen {
        case "memory": developerMemory(skipped: skippedMessages)
        case "failed": developerFailed
        case "cause": developerCause
        case "runs": developerRuns(target ?? "all")
        case "ttft": developerFirstText
        case "app": developerApp
        case "appbuild": developerAppBuild
        case "hangs": developerHangs
        case "hang": developerHang
        case "run": developerRun
        case "cache": target == "clean" ? developerCacheClean : developerCache
        case "miss": developerMiss
        case "misscall": developerMissCall
        case "context": developerContext
        case "tools": developerTools
        case "quality": developerQuality
        case "money": developerMoney
        case "server": developerServer
        case "model": developerModel
        case "evals": developerEvals
        case "suite": developerSuite
        case "version": developerVersion
        case "feature":
            switch target {
            case "apps": developerFeatureApps
            case "proactive": developerFeatureProactive
            case "tasks": developerFeatureTasks
            default: developerFeatureMemory
            }
        case "step":
            switch target {
            case "run:tools-appended|5": developerModelStepToolsAppended
            case "run:tools-merged|5": developerModelStepToolsMerged
            default: target?.hasSuffix("|4") == true ? developerToolStep : developerModelStep
            }
        case "text": developerText(target ?? "")
        default: developerHome
        }
    }

    static func developerMemory(skipped: Bool) -> String {
        let row = { (title: String, value: String?, detail: String?, red: Bool, reveal: String?) in
            let detailText = detail.map { #""\#($0)""# } ?? "null"
            let valueText = value.map { #""\#($0)""# } ?? "null"
            return #"{"title":"\#(title)","titleTone":"\#(value == nil && reveal == nil ? "sub" : "ink")","detail":\#(detailText),"detailTone":"sub","value":\#(valueText),"valueTone":"\#(red ? "red" : "sub")","compare":null,"swatch":null,"spark":null,"open":null,"reveal":\#(reveal ?? "null")}"#
        }
        let runs = skipped
            ? [
                row("12-12 03:10", "整理完成 · 214 条", nil, false, nil),
                row("12-11 22:41", "补整理 12-09 至 12-10", nil, false, nil),
                row("12-10 19:02", "跳过 1 条消息", nil, true, nil),
            ]
            : [
                row("12-12 03:10", "整理完成 · 214 条", nil, false, nil),
                row("12-11 22:41", "补整理 12-09 至 12-10", nil, false, nil),
                row("12-10 19:02", "被拒，没花钱，稍后再试", nil, false, nil),
            ]
        let skippedRows = skipped
            ? [row("12-10 03:12 你发的一条消息", nil, "拆到只剩这一条，花钱试了 3 次都没整理出来，所以没进长期记忆 · msg_7e9f…a1", false, #"{"threadId":"thread-main","messageId":"msg_7e9f0c21a1"}"#)]
            : [row("没有跳过的消息", nil, nil, false, nil)]
        return #"{"payload":{"screen":"memory","target":null,"title":"记忆整理","range":{"from":1764658800000,"to":1765263600000},"blocks":[{"kind":"section","title":"最近几次"},{"kind":"card","rows":[\#(runs.joined(separator: ","))]},{"kind":"section","title":"跳过的消息"},{"kind":"card","rows":[\#(skippedRows.joined(separator: ","))]},{"kind":"text","label":null,"body":"点一条回到对话里的那句话。模型断线时整理会等着，不会跳过；只有同一条消息花钱试满 3 次还失败才会出现在这里。","style":"body"}]}}"#
    }

    private static func demoRow(_ title: String, detail: String?, value: String?, red: Bool, open: String?) -> String {
        let detailText = detail.map { #""\#($0)""# } ?? "null"
        let valueText = value.map { #""\#($0)""# } ?? "null"
        return #"{"title":"\#(title)","titleTone":"ink","detail":\#(detailText),"detailTone":"sub","value":\#(valueText),"valueTone":"\#(red ? "red" : "sub")","swatch":null,"spark":null,"open":\#(open ?? "null")}"#
    }

    static let developerApp = #"""
    {"payload":{"screen":"app","target":null,"title":"App","range":{"from":1796094000000,"to":1796698800000},"blocks":[{"kind":"headline","items":[{"value":"7.5 ms/s","valueTone":"red","label":"滚动掉帧 · 2026.1209.1","sub":"目标 < 5 ms/s","subTone":"sub"}]},{"kind":"timeline","title":null,"header":null,"from":1796094000000,"to":1796698800000,"points":[{"t":1796536800000,"v":4.6},{"t":1796623200000,"v":7.4}],"dots":true,"minimum":0,"maximum":10,"target":5,"redBelow":null,"redAbove":5,"format":"count","deploys":[]},{"kind":"section","title":"按版本"},{"kind":"card","rows":[{"title":"2026.1209.1 (490)","titleTone":"ink","detail":"比上一版多 3.4 · 滚动 10 分钟 · 卡死 1 次","detailTone":"red","value":"7.5 ms/s","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":{"screen":"appbuild","target":"490"}},{"title":"2026.1208.2 (482)","titleTone":"ink","detail":"滚动 18 分钟 · 卡死 1 次","detailTone":"sub","value":"4.1 ms/s","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":{"screen":"appbuild","target":"482"}},{"title":"2026.1207.1 (471)","titleTone":"ink","detail":"滚动 10 分钟 · 卡死 0 次","detailTone":"sub","value":"21.5 ms/s","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":{"screen":"appbuild","target":"471"}}]},{"kind":"section","title":"其他"},{"kind":"card","rows":[{"title":"闪退","titleTone":"ink","detail":null,"detailTone":"sub","value":"0 次","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null},{"title":"卡死","titleTone":"ink","detail":null,"detailTone":"sub","value":"2 次","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":{"screen":"hangs","target":null}},{"title":"连不上服务器","titleTone":"ink","detail":null,"detailTone":"sub","value":"2 次","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null},{"title":"打开到能用","titleTone":"ink","detail":null,"detailTone":"sub","value":"1.2 秒","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null}]}]}}
    """#

    static let developerAppBuild = #"""
    {"payload":{"screen":"appbuild","target":"490","title":"这一版 App","range":{"from":1796094000000,"to":1796698800000},"blocks":[{"kind":"pairs","pairs":[{"key":"版本","value":"2026.1209.1 (490)","valueTone":"ink"},{"key":"滚动","value":"10 分钟","valueTone":"ink"},{"key":"掉帧（App 量）","value":"7.5 ms/s","valueTone":"red"},{"key":"掉帧（苹果统计）","value":"7.4 ms/s","valueTone":"red"}]},{"kind":"section","title":"按页面"},{"kind":"card","rows":[{"title":"聊天","titleTone":"ink","detail":"滚动 9 分钟","detailTone":"sub","value":"7.9 ms/s","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":null},{"title":"记忆","titleTone":"ink","detail":"滚动 2 分钟","detailTone":"sub","value":"5.6 ms/s","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":null}]},{"kind":"section","title":"卡死"},{"kind":"card","rows":[{"title":"BubbleLayout.place(_:)","titleTone":"ink","detail":"12-07 19:00 · BubbleLayout.swift:88","detailTone":"sub","value":"1.8 秒","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":{"screen":"hang","target":"h1"}}]}]}}
    """#

    static let developerHangs = #"""
    {"payload":{"screen":"hangs","target":null,"title":"卡死","range":{"from":1796094000000,"to":1796698800000},"blocks":[{"kind":"section","title":"2 次"},{"kind":"card","rows":[{"title":"BubbleLayout.place(_:)","titleTone":"ink","detail":"12-07 19:00 · BubbleLayout.swift:88","detailTone":"sub","value":"1.8 秒","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":{"screen":"hang","target":"h1"}},{"title":"没带调用栈","titleTone":"sub","detail":"12-06 19:00","detailTone":"sub","value":"1.2 秒","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":{"screen":"hang","target":"h2"}}]}]}}
    """#

    static let developerHang = #"""
    {"payload":{"screen":"hang","target":"h1","title":"这一次卡死","range":{"from":1796094000000,"to":1796698800000},"blocks":[{"kind":"pairs","pairs":[{"key":"时间","value":"12-07 19:00:00","valueTone":"ink"},{"key":"版本","value":"2026.1209.1 (490)","valueTone":"ink"},{"key":"卡了","value":"1.8 秒","valueTone":"red"}]},{"kind":"section","title":"卡住时主线程在做什么"},{"kind":"frames","frames":[{"name":"libsystem_kernel.dylib","location":null,"own":false},{"name":"BubbleLayout.place(_:)","location":"BubbleLayout.swift:88","own":true},{"name":"UIKitCore","location":null,"own":false}]}]}}
    """#

    static let developerFirstText = #"""
    {"payload":{"screen":"ttft","target":null,"title":"首字时间","range":{"from":1764658800000,"to":1765263600000},"blocks":[{"kind":"headline","items":[{"value":"20%","valueTone":"red","label":"对话里 10 秒内出第一个字","sub":"目标 ≥ 90% · 20 轮 · P50 19.8 秒 · P90 44.0 秒","subTone":"sub"}]},{"kind":"scatter","from":1764658800000,"to":1765263600000,"thresholdMs":10000,"deploys":[1764766800000,1764925200000,1765130400000],"legend":[{"swatch":"tool","label":"先调工具"},{"swatch":"model","label":"模型出第一个字前"},{"swatch":"prep","label":"准备上下文"}],"points":[{"t":1764676800000,"ms":3100,"scale":0.0435,"lead":"model","parts":[{"swatch":"prep","share":0.2903},{"swatch":"tool","share":0.0},{"swatch":"model","share":0.7097}],"row":{"title":"模型出第一个字前 2.2 秒","titleTone":"ink","detail":"12-02 21:00 · 对话","detailTone":"sub","value":"3.1 秒","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null}},{"t":1764698400000,"ms":14200,"scale":0.1994,"lead":"tool","parts":[{"swatch":"prep","share":0.0775},{"swatch":"tool","share":0.6901},{"swatch":"model","share":0.2324}],"row":{"title":"先调工具 9.8 秒 · web.fetch ×2","titleTone":"ink","detail":"12-03 03:00 · 对话","detailTone":"sub","value":"14.2 秒","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":null}},{"t":1764730800000,"ms":18500,"scale":0.2598,"lead":"tool","parts":[{"swatch":"prep","share":0.0703},{"swatch":"tool","share":0.6703},{"swatch":"model","share":0.2595}],"row":{"title":"先调工具 12.4 秒 · 记忆搜索","titleTone":"ink","detail":"12-03 12:00 · 对话","detailTone":"sub","value":"18.5 秒","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":null}},{"t":1764756000000,"ms":6200,"scale":0.0871,"lead":"model","parts":[{"swatch":"prep","share":0.1935},{"swatch":"tool","share":0.2903},{"swatch":"model","share":0.5161}],"row":{"title":"模型出第一个字前 3.2 秒","titleTone":"ink","detail":"12-03 19:00 · 对话","detailTone":"sub","value":"6.2 秒","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null}},{"t":1764777600000,"ms":22000,"scale":0.309,"lead":"model","parts":[{"swatch":"prep","share":0.0682},{"swatch":"tool","share":0.1909},{"swatch":"model","share":0.7409}],"row":{"title":"模型出第一个字前 16.3 秒","titleTone":"ink","detail":"12-04 01:00 · 对话","detailTone":"sub","value":"22.0 秒","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":null}},{"t":1764802800000,"ms":31000,"scale":0.4354,"lead":"tool","parts":[{"swatch":"prep","share":0.0452},{"swatch":"tool","share":0.8},{"swatch":"model","share":0.1548}],"row":{"title":"先调工具 24.8 秒 · web.fetch ×3","titleTone":"ink","detail":"12-04 08:00 · 对话","detailTone":"sub","value":"31.0 秒","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":null}},{"t":1764835200000,"ms":41500,"scale":0.5829,"lead":"tool","parts":[{"swatch":"prep","share":0.0386},{"swatch":"tool","share":0.8675},{"swatch":"model","share":0.094}],"row":{"title":"先调工具 36.0 秒 · 搜 Gmail ×4","titleTone":"ink","detail":"12-04 17:00 · 对话","detailTone":"sub","value":"41.5 秒","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":null}},{"t":1764856800000,"ms":12500,"scale":0.1756,"lead":"tool","parts":[{"swatch":"prep","share":0.08},{"swatch":"tool","share":0.648},{"swatch":"model","share":0.272}],"row":{"title":"先调工具 8.1 秒 · 记忆搜索","titleTone":"ink","detail":"12-04 23:00 · 对话","detailTone":"sub","value":"12.5 秒","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":null}},{"t":1764885600000,"ms":8400,"scale":0.118,"lead":"model","parts":[{"swatch":"prep","share":0.1548},{"swatch":"tool","share":0.2976},{"swatch":"model","share":0.5476}],"row":{"title":"模型出第一个字前 4.6 秒","titleTone":"ink","detail":"12-05 07:00 · 对话","detailTone":"sub","value":"8.4 秒","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null}},{"t":1764910800000,"ms":26000,"scale":0.3652,"lead":"tool","parts":[{"swatch":"prep","share":0.0654},{"swatch":"tool","share":0.7385},{"swatch":"model","share":0.1962}],"row":{"title":"先调工具 19.2 秒 · web.fetch ×2","titleTone":"ink","detail":"12-05 14:00 · 对话","detailTone":"sub","value":"26.0 秒","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":null}},{"t":1764939600000,"ms":58400,"scale":0.8202,"lead":"tool","parts":[{"swatch":"prep","share":0.0257},{"swatch":"tool","share":0.8904},{"swatch":"model","share":0.0839}],"row":{"title":"先调工具 52.0 秒 · web.fetch ×6","titleTone":"ink","detail":"12-05 22:00 · 对话","detailTone":"sub","value":"58.4 秒","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":null}},{"t":1764968400000,"ms":16000,"scale":0.2247,"lead":"model","parts":[{"swatch":"prep","share":0.075},{"swatch":"tool","share":0.1938},{"swatch":"model","share":0.7312}],"row":{"title":"模型出第一个字前 11.7 秒","titleTone":"ink","detail":"12-06 06:00 · 对话","detailTone":"sub","value":"16.0 秒","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":null}},{"t":1765000800000,"ms":35000,"scale":0.4916,"lead":"tool","parts":[{"swatch":"prep","share":0.0514},{"swatch":"tool","share":0.7886},{"swatch":"model","share":0.16}],"row":{"title":"先调工具 27.6 秒 · 搜 Gmail ×3","titleTone":"ink","detail":"12-06 15:00 · 对话","detailTone":"sub","value":"35.0 秒","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":null}},{"t":1765029600000,"ms":4800,"scale":0.0674,"lead":"model","parts":[{"swatch":"prep","share":0.1667},{"swatch":"tool","share":0.0},{"swatch":"model","share":0.8333}],"row":{"title":"模型出第一个字前 4.0 秒","titleTone":"ink","detail":"12-06 23:00 · 对话","detailTone":"sub","value":"4.8 秒","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null}},{"t":1765058400000,"ms":19800,"scale":0.2781,"lead":"tool","parts":[{"swatch":"prep","share":0.0707},{"swatch":"tool","share":0.6717},{"swatch":"model","share":0.2576}],"row":{"title":"先调工具 13.3 秒 · 记忆搜索 ×2","titleTone":"ink","detail":"12-07 07:00 · 对话","detailTone":"sub","value":"19.8 秒","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":null}},{"t":1765090800000,"ms":71200,"scale":1.0,"lead":"tool","parts":[{"swatch":"prep","share":0.0267},{"swatch":"tool","share":0.8904},{"swatch":"model","share":0.0829}],"row":{"title":"先调工具 63.4 秒 · web.fetch ×6","titleTone":"ink","detail":"12-07 16:00 · 对话","detailTone":"sub","value":"71.2 秒","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":null}},{"t":1765119600000,"ms":28000,"scale":0.3933,"lead":"model","parts":[{"swatch":"prep","share":0.0571},{"swatch":"tool","share":0.2214},{"swatch":"model","share":0.7214}],"row":{"title":"模型出第一个字前 20.2 秒","titleTone":"ink","detail":"12-08 00:00 · 对话","detailTone":"sub","value":"28.0 秒","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":null}},{"t":1765152000000,"ms":13300,"scale":0.1868,"lead":"tool","parts":[{"swatch":"prep","share":0.0827},{"swatch":"tool","share":0.6541},{"swatch":"model","share":0.2632}],"row":{"title":"先调工具 8.7 秒 · 读日历 ×2","titleTone":"ink","detail":"12-08 09:00 · 对话","detailTone":"sub","value":"13.3 秒","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":null}},{"t":1765184400000,"ms":44000,"scale":0.618,"lead":"tool","parts":[{"swatch":"prep","share":0.0477},{"swatch":"tool","share":0.8068},{"swatch":"model","share":0.1455}],"row":{"title":"先调工具 35.5 秒 · web.fetch ×4","titleTone":"ink","detail":"12-08 18:00 · 对话","detailTone":"sub","value":"44.0 秒","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":null}},{"t":1765216800000,"ms":24600,"scale":0.3455,"lead":"tool","parts":[{"swatch":"prep","share":0.061},{"swatch":"tool","share":0.7236},{"swatch":"model","share":0.2154}],"row":{"title":"先调工具 17.8 秒 · 搜 Gmail ×2","titleTone":"ink","detail":"12-09 03:00 · 对话","detailTone":"sub","value":"24.6 秒","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":null}}]},{"kind":"section","title":"慢在哪"},{"kind":"stack","head":null,"bars":[{"label":"全部轮次","total":"24.9s","spoken":"全部轮次平均 24.9 秒出第一个字：准备上下文 1.4 秒，先调工具 17.3 秒，模型出第一个字前 6.2 秒","scale":0.3846,"segments":[{"swatch":"prep","share":0.056},{"swatch":"tool","share":0.6949},{"swatch":"model","share":0.2491}]},{"label":"最慢 10%","total":"64.8s","spoken":"最慢 10% 的轮次平均 64.8 秒出第一个字：准备上下文 1.7 秒，先调工具 57.7 秒，模型出第一个字前 5.4 秒","scale":1.0,"segments":[{"swatch":"prep","share":0.0262},{"swatch":"tool","share":0.8904},{"swatch":"model","share":0.0833}]}],"legend":[],"caption":null},{"kind":"card","rows":[{"title":"准备上下文","titleTone":"ink","detail":"读记忆、拼提示词","detailTone":"sub","value":"1.4s","valueTone":"ink","compare":"→ 1.7s","swatch":"prep","spark":null,"open":null},{"title":"先调工具","titleTone":"ink","detail":"回答前先查东西，用户在这段只看到“在想”","detailTone":"sub","value":"17.3s","valueTone":"ink","compare":"→ 57.7s","swatch":"tool","spark":null,"open":null},{"title":"模型出第一个字前","titleTone":"ink","detail":"模型排队和思考","detailTone":"sub","value":"6.2s","valueTone":"ink","compare":"→ 5.4s","swatch":"model","spark":null,"open":null}]},{"kind":"section","title":"最慢的几轮"},{"kind":"card","rows":[{"title":"整理一下这周的新闻","titleTone":"ink","detail":"12-07 16:00","detailTone":"sub","value":"1.2 分钟","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":null},{"title":"下周去大阪的新干线订好了吗","titleTone":"ink","detail":"12-05 22:00","detailTone":"sub","value":"58.4 秒","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":null},{"title":"这个 GitHub 问题怎么修","titleTone":"ink","detail":"12-08 18:00","detailTone":"sub","value":"44.0 秒","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":null},{"title":"找一下房东上周的邮件","titleTone":"ink","detail":"12-04 17:00","detailTone":"sub","value":"41.5 秒","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":null},{"title":"信用卡账单到了吗","titleTone":"ink","detail":"12-06 15:00","detailTone":"sub","value":"35.0 秒","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":null}]}]}}
    """#

    static let developerFailed = #"""
    {"payload":{"screen":"failed","target":null,"title":"失败","range":{"from":1764658800000,"to":1765263600000},"blocks":[{"kind":"headline","items":[{"value":"2 轮","valueTone":"red","label":"失败 · 共 46 轮","sub":null,"subTone":"sub"}]},{"kind":"bars","bars":[{"label":"12-03","value":0},{"label":"12-04","value":1},{"label":"12-05","value":0},{"label":"12-06","value":0},{"label":"12-07","value":0},{"label":"12-08","value":1},{"label":"12-09","value":0},{"label":"12-10","value":0}],"maximum":3,"redFrom":1,"format":"count"},{"kind":"section","title":"按原因"},{"kind":"card","rows":[{"title":"模型服务限流（429）","titleTone":"ink","detail":"模型调用","detailTone":"sub","value":"1 轮","valueTone":"red","swatch":null,"spark":null,"open":{"screen":"cause","target":"PI_MODEL_RATE_LIMITED"}},{"title":"跑太久，超过时限","titleTone":"ink","detail":"服务器","detailTone":"sub","value":"1 轮","valueTone":"red","swatch":null,"spark":null,"open":{"screen":"cause","target":"RUN_EXECUTION_DEADLINE_EXCEEDED"}}]},{"kind":"section","title":"这几轮"},{"kind":"card","rows":[{"title":"12-08 07:30","titleTone":"ink","detail":null,"detailTone":"sub","value":"2026.1208.8","valueTone":"sub","swatch":null,"spark":null,"open":null},{"title":"12-04 22:14","titleTone":"ink","detail":null,"detailTone":"sub","value":"2026.1204.2","valueTone":"sub","swatch":null,"spark":null,"open":null}]}]}}
    """#

    static let developerCause = #"""
    {"payload":{"screen":"cause","target":"PI_MODEL_RATE_LIMITED","title":"失败原因","range":{"from":1764658800000,"to":1765263600000},"blocks":[{"kind":"pairs","pairs":[{"key":"错误","value":"模型服务限流（429）","valueTone":"ink"},{"key":"出在","value":"模型调用","valueTone":"ink"},{"key":"次数","value":"1","valueTone":"ink"},{"key":"涉及版本","value":"2026.1208.8","valueTone":"ink"}]},{"kind":"section","title":"这几轮 · 点进去看是哪一步"},{"kind":"card","rows":[{"title":"收件箱","titleTone":"ink","detail":"12-08 07:30 · 2.4 分钟 · 工具 6 次 · 2026.1208.8","detailTone":"sub","value":"失败","valueTone":"red","swatch":null,"spark":null,"open":null}]}]}}
    """#

    static func developerRuns(_ target: String) -> String {
        let rows: [(String, String, String?, Bool, [String])] = [
            ("明天东京天气怎么样？", "12-10 08:12 · 对话 · 首字 3.1 秒", nil, false, []),
            ("收件箱", "12-08 07:30 · 收件箱 · 工具 6 次", "失败", true, ["failed"]),
            ("帮我把周报发给老板", "12-07 21:40 · 对话 · 首字 14.2 秒 · 工具 2 次", "你叫停", false, ["slow", "halted"]),
            ("下周去大阪的新干线订好了吗", "12-04 22:14 · 对话 · 首字 8.4 秒 · 工具 4 次", "失败、工具出错", true, ["failed", "tool"]),
        ]
        let only = ["denied": "你拒绝了批准的轮次", "undone": "做完又撤回的轮次", "proposed": "发了提案的轮次", "subtasks": "拆了子任务的轮次", "subtaskfailed": "子任务失败或卡住的轮次", "subtaskstopped": "子任务被你停掉的轮次"]
        if let title = only[target] {
            let first = demoRow(rows[2].0, detail: rows[2].1, value: rows[2].2, red: rows[2].3, open: #"{"screen":"run","target":"run:weather"}"#)
            return #"{"payload":{"screen":"runs","target":"\#(target)","title":"所有轮次","range":{"from":1764658800000,"to":1765263600000},"blocks":[{"kind":"section","title":"\#(title) · 1"},{"kind":"card","rows":[\#(first)]}]}}"#
        }
        let filters = [("all", "全部"), ("failed", "失败"), ("slow", "慢"), ("halted", "叫停"), ("tool", "工具出错")]
        let counts = ["all": 4, "failed": 2, "slow": 1, "halted": 1, "tool": 1]
        let options = filters.map { key, label in
            #"{"label":"\#(label) \#(counts[key] ?? 0)","selected":\#(key == target),"open":{"screen":"runs","target":"\#(key)"}}"#
        }
        let shown = rows.filter { target == "all" || $0.4.contains(target) }
        let cards = shown.isEmpty
            ? [demoRow("这段时间没有", detail: nil, value: nil, red: false, open: nil)]
            : shown.map { demoRow($0.0, detail: $0.1, value: $0.2, red: $0.3, open: #"{"screen":"run","target":"run:weather"}"#) }
        return #"{"payload":{"screen":"runs","target":"\#(target)","title":"所有轮次","range":{"from":1764658800000,"to":1765263600000},"blocks":[{"kind":"picker","options":[\#(options.joined(separator: ","))]},{"kind":"card","rows":[\#(cards.joined(separator: ","))]}]}}"#
    }

    static let developerServer = #"""
    {"payload":{"screen":"server","target":null,"title":"服务器","range":{"from":1796612400000,"to":1797217200000},"blocks":[{"kind":"card","rows":[{"title":"在跑","titleTone":"ink","detail":null,"detailTone":"sub","value":"2026.1214.1","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null},{"title":"已合并没上线","titleTone":"ink","detail":null,"detailTone":"sub","value":"1 次","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null}]},{"kind":"section","title":"能不能用"},{"kind":"card","rows":[{"title":"可用时间","titleTone":"ink","detail":null,"detailTone":"sub","value":"16.39%","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null},{"title":"意外重启","titleTone":"ink","detail":null,"detailTone":"sub","value":"0","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null}]},{"kind":"section","title":"上线记录"},{"kind":"card","rows":[{"title":"2026.1214.1","titleTone":"ink","detail":"12-14 09:30 · #11 新的改动","detailTone":"sub","value":"评测 1 套退步、失败 2 轮","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":{"screen":"version","target":"2026-12-14T00:30:00.000Z|2026-12-14-cbbbbbbbbbbbb"},"reveal":null},{"title":"12-13 21:00 上线失败","titleTone":"ink","detail":"出包被拒 · 生产没动","detailTone":"sub","value":"失败","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null},{"title":"2026.1213.1","titleTone":"ink","detail":"12-13 09:30 · #10 旧的改动","detailTone":"sub","value":null,"valueTone":"red","compare":null,"swatch":null,"spark":null,"open":{"screen":"version","target":"2026-12-13T00:30:00.000Z|2026-12-13-caaaaaaaaaaaa"},"reveal":null}]},{"kind":"section","title":"机器资源"},{"kind":"timeline","title":"CPU","header":"现在 12% · 最高 68%","from":1796612400000,"to":1797217200000,"points":[{"t":1796616600000,"v":99},{"t":1796625000000,"v":89},{"t":1796633400000,"v":119},{"t":1796641800000,"v":84},{"t":1796650200000,"v":112},{"t":1796658600000,"v":102},{"t":1796667000000,"v":83},{"t":1796675400000,"v":110},{"t":1796683800000,"v":82},{"t":1796692200000,"v":106},{"t":1796700600000,"v":84},{"t":1796709000000,"v":85},{"t":1796717400000,"v":105},{"t":1796725800000,"v":130},{"t":1796734200000,"v":87},{"t":1796742600000,"v":93},{"t":1796751000000,"v":118},{"t":1796759400000,"v":137},{"t":1796767800000,"v":115},{"t":1796776200000,"v":104},{"t":1796784600000,"v":139},{"t":1796793000000,"v":83},{"t":1796801400000,"v":132},{"t":1796809800000,"v":97},{"t":1796818200000,"v":89},{"t":1796826600000,"v":87},{"t":1796835000000,"v":99},{"t":1796843400000,"v":129},{"t":1796851800000,"v":91},{"t":1796860200000,"v":115},{"t":1796868600000,"v":678},{"t":1796877000000,"v":102},{"t":1796885400000,"v":113},{"t":1796893800000,"v":84},{"t":1796902200000,"v":84},{"t":1796910600000,"v":92},{"t":1796919000000,"v":121},{"t":1796927400000,"v":106},{"t":1796935800000,"v":99},{"t":1796944200000,"v":115},{"t":1796952600000,"v":107},{"t":1796961000000,"v":98},{"t":1796969400000,"v":128},{"t":1796977800000,"v":122},{"t":1796986200000,"v":95},{"t":1796994600000,"v":114},{"t":1797003000000,"v":112},{"t":1797011400000,"v":133},{"t":1797019800000,"v":124},{"t":1797028200000,"v":97},{"t":1797036600000,"v":139},{"t":1797045000000,"v":87},{"t":1797053400000,"v":105},{"t":1797061800000,"v":125},{"t":1797070200000,"v":89},{"t":1797078600000,"v":669},{"t":1797087000000,"v":82},{"t":1797095400000,"v":120},{"t":1797103800000,"v":126},{"t":1797112200000,"v":114},{"t":1797120600000,"v":133},{"t":1797129000000,"v":99},{"t":1797137400000,"v":122},{"t":1797145800000,"v":116},{"t":1797154200000,"v":115},{"t":1797162600000,"v":107},{"t":1797171000000,"v":130},{"t":1797179400000,"v":137},{"t":1797187800000,"v":108},{"t":1797196200000,"v":120},{"t":1797204600000,"v":84},{"t":1797213000000,"v":122}],"dots":false,"minimum":0,"maximum":1000,"target":800,"redBelow":null,"redAbove":800,"format":"permille","deploys":[1796868600000,1797078600000]},{"kind":"timeline","title":"内存（服务进程）","header":"现在 2.3 GB · 最高 2.3 GB","from":1796612400000,"to":1797217200000,"points":[{"t":1796616600000,"v":1682195524},{"t":1796625000000,"v":1717986918},{"t":1796633400000,"v":1753778313},{"t":1796641800000,"v":1789569707},{"t":1796650200000,"v":1825361101},{"t":1796658600000,"v":1861152495},{"t":1796667000000,"v":1896943889},{"t":1796675400000,"v":1932735283},{"t":1796683800000,"v":1968526677},{"t":1796692200000,"v":2004318071},{"t":1796700600000,"v":2040109466},{"t":1796709000000,"v":2075900860},{"t":1796717400000,"v":2111692254},{"t":1796725800000,"v":2147483648},{"t":1796734200000,"v":2183275042},{"t":1796742600000,"v":2219066436},{"t":1796751000000,"v":2254857830},{"t":1796759400000,"v":2290649225},{"t":1796767800000,"v":2326440619},{"t":1796776200000,"v":2362232013},{"t":1796784600000,"v":2398023407},{"t":1796793000000,"v":2433814801},{"t":1796801400000,"v":2469606195},{"t":1796809800000,"v":2469606195},{"t":1796818200000,"v":2469606195},{"t":1796826600000,"v":2469606195},{"t":1796835000000,"v":2469606195},{"t":1796843400000,"v":2469606195},{"t":1796851800000,"v":2469606195},{"t":1796860200000,"v":2469606195},{"t":1796868600000,"v":966367642},{"t":1796877000000,"v":1002159036},{"t":1796885400000,"v":1037950430},{"t":1796893800000,"v":1073741824},{"t":1796902200000,"v":1109533218},{"t":1796910600000,"v":1145324612},{"t":1796919000000,"v":1181116006},{"t":1796927400000,"v":1216907401},{"t":1796935800000,"v":1252698795},{"t":1796944200000,"v":1288490189},{"t":1796952600000,"v":1324281583},{"t":1796961000000,"v":1360072977},{"t":1796969400000,"v":1395864371},{"t":1796977800000,"v":1431655765},{"t":1796986200000,"v":1467447159},{"t":1796994600000,"v":1503238554},{"t":1797003000000,"v":1539029948},{"t":1797011400000,"v":1574821342},{"t":1797019800000,"v":1610612736},{"t":1797028200000,"v":1646404130},{"t":1797036600000,"v":1682195524},{"t":1797045000000,"v":1717986918},{"t":1797053400000,"v":1753778313},{"t":1797061800000,"v":1789569707},{"t":1797070200000,"v":1825361101},{"t":1797078600000,"v":1861152495},{"t":1797087000000,"v":1896943889},{"t":1797095400000,"v":1932735283},{"t":1797103800000,"v":1968526677},{"t":1797112200000,"v":2004318071},{"t":1797120600000,"v":2040109466},{"t":1797129000000,"v":2075900860},{"t":1797137400000,"v":2111692254},{"t":1797145800000,"v":2147483648},{"t":1797154200000,"v":2183275042},{"t":1797162600000,"v":2219066436},{"t":1797171000000,"v":2254857830},{"t":1797179400000,"v":2290649225},{"t":1797187800000,"v":2326440619},{"t":1797196200000,"v":2362232013},{"t":1797204600000,"v":2398023407},{"t":1797213000000,"v":2433814801}],"dots":false,"minimum":869730877.8000001,"maximum":2840047124.25,"target":null,"redBelow":null,"redAbove":null,"format":"bytes","deploys":[1796868600000,1797078600000]},{"kind":"timeline","title":"磁盘剩余","header":"现在 114 GB · 最高 118 GB","from":1796612400000,"to":1797217200000,"points":[{"t":1796616600000,"v":126701535232},{"t":1796625000000,"v":126647848141},{"t":1796633400000,"v":126594161050},{"t":1796641800000,"v":126540473958},{"t":1796650200000,"v":126486786867},{"t":1796658600000,"v":126433099776},{"t":1796667000000,"v":126379412685},{"t":1796675400000,"v":126325725594},{"t":1796683800000,"v":126272038502},{"t":1796692200000,"v":126218351411},{"t":1796700600000,"v":126164664320},{"t":1796709000000,"v":126110977229},{"t":1796717400000,"v":126057290138},{"t":1796725800000,"v":126003603046},{"t":1796734200000,"v":125949915955},{"t":1796742600000,"v":125896228864},{"t":1796751000000,"v":125842541773},{"t":1796759400000,"v":125788854682},{"t":1796767800000,"v":125735167590},{"t":1796776200000,"v":125681480499},{"t":1796784600000,"v":125627793408},{"t":1796793000000,"v":125574106317},{"t":1796801400000,"v":125520419226},{"t":1796809800000,"v":125466732134},{"t":1796818200000,"v":125413045043},{"t":1796826600000,"v":125359357952},{"t":1796835000000,"v":125305670861},{"t":1796843400000,"v":125251983770},{"t":1796851800000,"v":125198296678},{"t":1796860200000,"v":125144609587},{"t":1796868600000,"v":125090922496},{"t":1796877000000,"v":125037235405},{"t":1796885400000,"v":124983548314},{"t":1796893800000,"v":124929861222},{"t":1796902200000,"v":124876174131},{"t":1796910600000,"v":124822487040},{"t":1796919000000,"v":124768799949},{"t":1796927400000,"v":124715112858},{"t":1796935800000,"v":124661425766},{"t":1796944200000,"v":124607738675},{"t":1796952600000,"v":124554051584},{"t":1796961000000,"v":124500364493},{"t":1796969400000,"v":124446677402},{"t":1796977800000,"v":124392990310},{"t":1796986200000,"v":124339303219},{"t":1796994600000,"v":124285616128},{"t":1797003000000,"v":124231929037},{"t":1797011400000,"v":124178241946},{"t":1797019800000,"v":124124554854},{"t":1797028200000,"v":124070867763},{"t":1797036600000,"v":124017180672},{"t":1797045000000,"v":123963493581},{"t":1797053400000,"v":123909806490},{"t":1797061800000,"v":123856119398},{"t":1797070200000,"v":123802432307},{"t":1797078600000,"v":123748745216},{"t":1797087000000,"v":123695058125},{"t":1797095400000,"v":123641371034},{"t":1797103800000,"v":123587683942},{"t":1797112200000,"v":123533996851},{"t":1797120600000,"v":123480309760},{"t":1797129000000,"v":123426622669},{"t":1797137400000,"v":123372935578},{"t":1797145800000,"v":123319248486},{"t":1797154200000,"v":123265561395},{"t":1797162600000,"v":123211874304},{"t":1797171000000,"v":123158187213},{"t":1797179400000,"v":123104500122},{"t":1797187800000,"v":123050813030},{"t":1797196200000,"v":122997125939},{"t":1797204600000,"v":122943438848},{"t":1797213000000,"v":122889751757}],"dots":false,"minimum":110600776581.3,"maximum":145706765516.8,"target":null,"redBelow":null,"redAbove":null,"format":"bytes","deploys":[1796868600000,1797078600000]},{"kind":"timeline","title":"数据库大小","header":"现在 678 MB · 最高 678 MB","from":1796612400000,"to":1797217200000,"points":[{"t":1796616600000,"v":629145600},{"t":1796625000000,"v":630299034},{"t":1796633400000,"v":631452467},{"t":1796641800000,"v":632605901},{"t":1796650200000,"v":633759334},{"t":1796658600000,"v":634912768},{"t":1796667000000,"v":636066202},{"t":1796675400000,"v":637219635},{"t":1796683800000,"v":638373069},{"t":1796692200000,"v":639526502},{"t":1796700600000,"v":640679936},{"t":1796709000000,"v":641833370},{"t":1796717400000,"v":642986803},{"t":1796725800000,"v":644140237},{"t":1796734200000,"v":645293670},{"t":1796742600000,"v":646447104},{"t":1796751000000,"v":647600538},{"t":1796759400000,"v":648753971},{"t":1796767800000,"v":649907405},{"t":1796776200000,"v":651060838},{"t":1796784600000,"v":652214272},{"t":1796793000000,"v":653367706},{"t":1796801400000,"v":654521139},{"t":1796809800000,"v":655674573},{"t":1796818200000,"v":656828006},{"t":1796826600000,"v":657981440},{"t":1796835000000,"v":659134874},{"t":1796843400000,"v":660288307},{"t":1796851800000,"v":661441741},{"t":1796860200000,"v":662595174},{"t":1796868600000,"v":663748608},{"t":1796877000000,"v":664902042},{"t":1796885400000,"v":666055475},{"t":1796893800000,"v":667208909},{"t":1796902200000,"v":668362342},{"t":1796910600000,"v":669515776},{"t":1796919000000,"v":670669210},{"t":1796927400000,"v":671822643},{"t":1796935800000,"v":672976077},{"t":1796944200000,"v":674129510},{"t":1796952600000,"v":675282944},{"t":1796961000000,"v":676436378},{"t":1796969400000,"v":677589811},{"t":1796977800000,"v":678743245},{"t":1796986200000,"v":679896678},{"t":1796994600000,"v":681050112},{"t":1797003000000,"v":682203546},{"t":1797011400000,"v":683356979},{"t":1797019800000,"v":684510413},{"t":1797028200000,"v":685663846},{"t":1797036600000,"v":686817280},{"t":1797045000000,"v":687970714},{"t":1797053400000,"v":689124147},{"t":1797061800000,"v":690277581},{"t":1797070200000,"v":691431014},{"t":1797078600000,"v":692584448},{"t":1797087000000,"v":693737882},{"t":1797095400000,"v":694891315},{"t":1797103800000,"v":696044749},{"t":1797112200000,"v":697198182},{"t":1797120600000,"v":698351616},{"t":1797129000000,"v":699505050},{"t":1797137400000,"v":700658483},{"t":1797145800000,"v":701811917},{"t":1797154200000,"v":702965350},{"t":1797162600000,"v":704118784},{"t":1797171000000,"v":705272218},{"t":1797179400000,"v":706425651},{"t":1797187800000,"v":707579085},{"t":1797196200000,"v":708732518},{"t":1797204600000,"v":709885952},{"t":1797213000000,"v":711039386}],"dots":false,"minimum":566231040.0,"maximum":817695293.9,"target":null,"redBelow":null,"redAbove":null,"format":"bytes","deploys":[1796868600000,1797078600000]},{"kind":"timeline","title":"网络","header":"现在 59.7 KB/s · 最高 929 KB/s","from":1796612400000,"to":1797217200000,"points":[{"t":1796616600000,"v":46986},{"t":1796625000000,"v":61157},{"t":1796633400000,"v":54146},{"t":1796641800000,"v":32137},{"t":1796650200000,"v":36282},{"t":1796658600000,"v":47868},{"t":1796667000000,"v":21404},{"t":1796675400000,"v":39391},{"t":1796683800000,"v":27363},{"t":1796692200000,"v":25276},{"t":1796700600000,"v":22895},{"t":1796709000000,"v":51947},{"t":1796717400000,"v":25778},{"t":1796725800000,"v":30622},{"t":1796734200000,"v":36493},{"t":1796742600000,"v":56173},{"t":1796751000000,"v":23781},{"t":1796759400000,"v":38879},{"t":1796767800000,"v":42985},{"t":1796776200000,"v":56663},{"t":1796784600000,"v":54038},{"t":1796793000000,"v":55869},{"t":1796801400000,"v":31884},{"t":1796809800000,"v":37491},{"t":1796818200000,"v":35175},{"t":1796826600000,"v":56697},{"t":1796835000000,"v":59709},{"t":1796843400000,"v":26662},{"t":1796851800000,"v":27698},{"t":1796860200000,"v":29981},{"t":1796868600000,"v":951637},{"t":1796877000000,"v":40344},{"t":1796885400000,"v":44610},{"t":1796893800000,"v":31242},{"t":1796902200000,"v":20648},{"t":1796910600000,"v":37640},{"t":1796919000000,"v":35605},{"t":1796927400000,"v":43677},{"t":1796935800000,"v":59519},{"t":1796944200000,"v":48763},{"t":1796952600000,"v":41595},{"t":1796961000000,"v":45777},{"t":1796969400000,"v":48177},{"t":1796977800000,"v":22692},{"t":1796986200000,"v":57325},{"t":1796994600000,"v":52428},{"t":1797003000000,"v":56300},{"t":1797011400000,"v":53161},{"t":1797019800000,"v":36552},{"t":1797028200000,"v":36822},{"t":1797036600000,"v":24721},{"t":1797045000000,"v":46461},{"t":1797053400000,"v":23030},{"t":1797061800000,"v":23239},{"t":1797070200000,"v":29031},{"t":1797078600000,"v":948728},{"t":1797087000000,"v":34409},{"t":1797095400000,"v":22633},{"t":1797103800000,"v":20490},{"t":1797112200000,"v":26676},{"t":1797120600000,"v":24636},{"t":1797129000000,"v":35373},{"t":1797137400000,"v":21525},{"t":1797145800000,"v":56293},{"t":1797154200000,"v":45632},{"t":1797162600000,"v":26565},{"t":1797171000000,"v":30812},{"t":1797179400000,"v":34709},{"t":1797187800000,"v":35396},{"t":1797196200000,"v":25512},{"t":1797204600000,"v":55252},{"t":1797213000000,"v":61157}],"dots":false,"minimum":18441.0,"maximum":1094382.5499999998,"target":null,"redBelow":null,"redAbove":null,"format":"bytesPerSecond","deploys":[1796868600000,1797078600000]},{"kind":"section","title":"其他依赖"},{"kind":"card","rows":[{"title":"gmail 要重新授权","titleTone":"ink","detail":"从 12-12 09:00 起","detailTone":"sub","value":"坏了","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null}]}]}}
    """#

    static let developerModel = #"""
    {"payload":{"screen":"model","target":null,"title":"模型服务","range":{"from":1796612400000,"to":1797217200000},"blocks":[{"kind":"timeline","title":"调用出错率","header":"现在 0.0% · 最高 9.4%","from":1796612400000,"to":1797217200000,"points":[{"t":1796618700000,"v":0},{"t":1796631300000,"v":0},{"t":1796643900000,"v":0.002},{"t":1796656500000,"v":null},{"t":1796669100000,"v":0},{"t":1796681700000,"v":0.0166},{"t":1796694300000,"v":0.0005},{"t":1796706900000,"v":0},{"t":1796719500000,"v":0},{"t":1796732100000,"v":0.0109},{"t":1796744700000,"v":null},{"t":1796757300000,"v":0.0106},{"t":1796769900000,"v":0},{"t":1796782500000,"v":0},{"t":1796795100000,"v":0},{"t":1796807700000,"v":0.0073},{"t":1796820300000,"v":0.0154},{"t":1796832900000,"v":null},{"t":1796845500000,"v":0},{"t":1796858100000,"v":0},{"t":1796870700000,"v":0},{"t":1796883300000,"v":0.0162},{"t":1796895900000,"v":0},{"t":1796908500000,"v":0},{"t":1796921100000,"v":null},{"t":1796933700000,"v":0},{"t":1796946300000,"v":0},{"t":1796958900000,"v":0},{"t":1796971500000,"v":0.0104},{"t":1796984100000,"v":0},{"t":1796996700000,"v":0.0006},{"t":1797009300000,"v":null},{"t":1797021900000,"v":0.0052},{"t":1797034500000,"v":0},{"t":1797047100000,"v":0},{"t":1797059700000,"v":0},{"t":1797072300000,"v":0},{"t":1797084900000,"v":0},{"t":1797097500000,"v":null},{"t":1797110100000,"v":0},{"t":1797122700000,"v":0},{"t":1797135300000,"v":0.0932},{"t":1797147900000,"v":0.0936},{"t":1797160500000,"v":0.0918},{"t":1797173100000,"v":0.0125},{"t":1797185700000,"v":null},{"t":1797198300000,"v":0},{"t":1797210900000,"v":0}],"dots":true,"minimum":0,"maximum":0.2,"target":0.05,"redBelow":null,"redAbove":0.05,"format":"percent","deploys":[1796870700000,1797097500000]},{"kind":"timeline","title":"服务商回第一个字（P50）","header":"现在 1.8 秒 · 最高 8.3 秒","from":1796612400000,"to":1797217200000,"points":[{"t":1796618700000,"v":1984},{"t":1796631300000,"v":2122},{"t":1796643900000,"v":2240},{"t":1796656500000,"v":null},{"t":1796669100000,"v":1668},{"t":1796681700000,"v":2128},{"t":1796694300000,"v":2328},{"t":1796706900000,"v":2226},{"t":1796719500000,"v":2200},{"t":1796732100000,"v":1982},{"t":1796744700000,"v":null},{"t":1796757300000,"v":1743},{"t":1796769900000,"v":2231},{"t":1796782500000,"v":1866},{"t":1796795100000,"v":2241},{"t":1796807700000,"v":2377},{"t":1796820300000,"v":1917},{"t":1796832900000,"v":null},{"t":1796845500000,"v":1921},{"t":1796858100000,"v":2357},{"t":1796870700000,"v":2180},{"t":1796883300000,"v":1736},{"t":1796895900000,"v":1702},{"t":1796908500000,"v":1721},{"t":1796921100000,"v":null},{"t":1796933700000,"v":2324},{"t":1796946300000,"v":2245},{"t":1796958900000,"v":1717},{"t":1796971500000,"v":2261},{"t":1796984100000,"v":2384},{"t":1796996700000,"v":2126},{"t":1797009300000,"v":null},{"t":1797021900000,"v":1880},{"t":1797034500000,"v":2039},{"t":1797047100000,"v":1705},{"t":1797059700000,"v":1611},{"t":1797072300000,"v":2377},{"t":1797084900000,"v":2120},{"t":1797097500000,"v":null},{"t":1797110100000,"v":2021},{"t":1797122700000,"v":2347},{"t":1797135300000,"v":7947},{"t":1797147900000,"v":8297},{"t":1797160500000,"v":8261},{"t":1797173100000,"v":1769},{"t":1797185700000,"v":null},{"t":1797198300000,"v":1801},{"t":1797210900000,"v":1834}],"dots":true,"minimum":0,"maximum":9542.00349375025,"target":null,"redBelow":null,"redAbove":null,"format":"seconds","deploys":[1796870700000,1797097500000]}]}}
    """#

    static let developerEvals = #"""
    {"payload":{"screen":"evals","target":null,"title":"评测","range":{"from":1796612400000,"to":1797217200000},"blocks":[{"kind":"headline","items":[{"value":"1","valueTone":"red","label":"套比上一版退步","sub":"2026.1214.1 对比 2026.1213.1","subTone":"sub"}]},{"kind":"section","title":"这一版新错的题"},{"kind":"card","rows":[{"title":"那家拉面店叫什么","titleTone":"ink","detail":"记忆检索 · 找回了别的店","detailTone":"sub","value":null,"valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":{"screen":"suite","target":"memory-retrieval"},"reveal":null}]},{"kind":"section","title":"记忆"},{"kind":"card","rows":[{"title":"记忆检索","titleTone":"ink","detail":null,"detailTone":"sub","value":"1 / 3","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":{"screen":"suite","target":"memory-retrieval"},"reveal":null}]},{"kind":"section","title":"主动"},{"kind":"card","rows":[{"title":"主人规则","titleTone":"ink","detail":null,"detailTone":"sub","value":"2 / 2","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":{"screen":"suite","target":"owner-rule"},"reveal":null}]}]}}
    """#

    static let developerSuite = #"""
    {"payload":{"screen":"suite","target":"memory-retrieval","title":"记忆检索","range":{"from":1796612400000,"to":1797217200000},"blocks":[{"kind":"headline","items":[{"value":"1 / 3","valueTone":"red","label":"这一版对的题","sub":"比上一版少对 1 题","subTone":"red"}]},{"kind":"section","title":"错的题"},{"kind":"card","rows":[{"title":"那家拉面店叫什么","titleTone":"ink","detail":"这一版新错 · 错成：找回了别的店","detailTone":"red","value":null,"valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null},{"title":"q3","titleTone":"ink","detail":"一直错","detailTone":"sub","value":null,"valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null}]},{"kind":"card","rows":[{"title":"其余 1 题","titleTone":"ink","detail":null,"detailTone":"sub","value":"最近 2 版都对","valueTone":"sub","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null}]}]}}
    """#

    static let developerVersion = #"""
    {"payload":{"screen":"version","target":"2026-12-14T00:30:00.000Z|2026-12-14-cbbbbbbbbbbbb","title":"这一版","range":null,"blocks":[{"kind":"pairs","pairs":[{"key":"上线","value":"12-14 09:30:00","valueTone":"ink"},{"key":"提交","value":"bbbbbbbbbbbb","valueTone":"ink"}]},{"kind":"text","label":null,"body":"#11 新的改动","style":"body","mark":null},{"kind":"card","rows":[{"title":"评测","titleTone":"ink","detail":null,"detailTone":"sub","value":"1 套退步","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":{"screen":"evals","target":null},"reveal":null},{"title":"失败","titleTone":"ink","detail":null,"detailTone":"sub","value":"2 / 3 轮","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null}]},{"kind":"section","title":"这一版期间的轮次 · 3"},{"kind":"card","rows":[{"title":"对话","titleTone":"ink","detail":"12-14 11:05 · 对话","detailTone":"sub","value":"失败","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":{"screen":"run","target":"run:child"},"reveal":null},{"title":"对话","titleTone":"ink","detail":"12-14 11:00 · 对话","detailTone":"sub","value":"失败","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":{"screen":"run","target":"run:split"},"reveal":null},{"title":"对话","titleTone":"ink","detail":"12-14 10:00 · 对话","detailTone":"sub","value":"你拒绝","valueTone":"sub","compare":null,"swatch":null,"spark":null,"open":{"screen":"run","target":"run:asked"},"reveal":null}]}]}}
    """#

    static let developerFeatureMemory = #"""
    {"payload":{"screen":"feature","target":"memory","title":"长期记忆","range":{"from":1796612400000,"to":1797217200000},"blocks":[{"kind":"section","title":"实际使用"},{"kind":"card","rows":[{"title":"你撤回的记忆改动","titleTone":"ink","detail":null,"detailTone":"sub","value":"0 批","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":{"screen":"memory","target":null},"reveal":null}]},{"kind":"section","title":"评测"},{"kind":"card","rows":[{"title":"记忆检索","titleTone":"ink","detail":null,"detailTone":"sub","value":"1 / 3","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":{"screen":"suite","target":"memory-retrieval"},"reveal":null}]}]}}
    """#

    static let developerFeatureApps = #"""
    {"payload":{"screen":"feature","target":"apps","title":"接应用办事","range":{"from":1796612400000,"to":1797217200000},"blocks":[{"kind":"section","title":"实际使用"},{"kind":"card","rows":[{"title":"工具调用失败率","titleTone":"ink","detail":null,"detailTone":"sub","value":"—","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":{"screen":"tools","target":null},"reveal":null},{"title":"你拒绝的批准","titleTone":"ink","detail":null,"detailTone":"sub","value":"1 / 1","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":{"screen":"runs","target":"denied"},"reveal":null},{"title":"做完又撤回","titleTone":"ink","detail":null,"detailTone":"sub","value":"0 次","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":{"screen":"runs","target":"undone"},"reveal":null},{"title":"要重新授权的连接","titleTone":"ink","detail":null,"detailTone":"sub","value":"1 个","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":{"screen":"server","target":null},"reveal":null}]},{"kind":"section","title":"评测"},{"kind":"card","rows":[{"title":"还没有评测成绩","titleTone":"sub","detail":null,"detailTone":"sub","value":null,"valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null}]}]}}
    """#

    static let developerFeatureProactive = #"""
    {"payload":{"screen":"feature","target":"proactive","title":"主动","range":{"from":1796612400000,"to":1797217200000},"blocks":[{"kind":"section","title":"实际使用"},{"kind":"card","rows":[{"title":"发出的提案","titleTone":"ink","detail":null,"detailTone":"sub","value":"2 条","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":{"screen":"runs","target":"proposed"},"reveal":null},{"title":"你采纳 / 没理 / 拒绝","titleTone":"ink","detail":null,"detailTone":"sub","value":"0 / 1 / 1","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":{"screen":"runs","target":"proposed"},"reveal":null},{"title":"条件满足、触发了的任务","titleTone":"ink","detail":null,"detailTone":"sub","value":"0 个","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null}]},{"kind":"section","title":"评测"},{"kind":"card","rows":[{"title":"主人规则","titleTone":"ink","detail":null,"detailTone":"sub","value":"2 / 2","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":{"screen":"suite","target":"owner-rule"},"reveal":null}]}]}}
    """#

    static let developerFeatureTasks = #"""
    {"payload":{"screen":"feature","target":"tasks","title":"拆任务","range":{"from":1796612400000,"to":1797217200000},"blocks":[{"kind":"section","title":"实际使用"},{"kind":"card","rows":[{"title":"拆了子任务的轮次","titleTone":"ink","detail":null,"detailTone":"sub","value":"1 轮","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":{"screen":"runs","target":"subtasks"},"reveal":null},{"title":"子任务失败 / 卡住","titleTone":"ink","detail":null,"detailTone":"sub","value":"1 / 1","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":{"screen":"runs","target":"subtaskfailed"},"reveal":null},{"title":"你停掉的子任务","titleTone":"ink","detail":null,"detailTone":"sub","value":"0 个","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":{"screen":"runs","target":"subtaskstopped"},"reveal":null}]},{"kind":"section","title":"评测"},{"kind":"card","rows":[{"title":"还没有评测成绩","titleTone":"sub","detail":null,"detailTone":"sub","value":null,"valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null}]}]}}
    """#

    static let developerCache = #"""
    {"payload":{"screen":"cache","target":null,"title":"缓存","range":{"from":1796612400000,"to":1797217200000},"blocks":[{"kind":"headline","items":[{"value":"56%","valueTone":"red","label":"命中率","sub":"目标 ≥ 85%","subTone":"sub"},{"value":"$0.67","valueTone":"red","label":"可以避免的重算","sub":"目标 $0","subTone":"sub"}]},{"kind":"timeline","title":null,"header":null,"from":1796612400000,"to":1797217200000,"points":[{"t":1796612400000,"v":null},{"t":1796698800000,"v":null},{"t":1796785200000,"v":null},{"t":1796871600000,"v":null},{"t":1796958000000,"v":null},{"t":1797044400000,"v":null},{"t":1797130800000,"v":0.5623821892393321},{"t":1797217200000,"v":null}],"dots":true,"minimum":0,"maximum":1,"target":0.85,"redBelow":0.85,"redAbove":null,"format":"percent","deploys":[]},{"kind":"card","rows":[{"title":"缓存能留多久","titleTone":"ink","detail":"claude-sonnet-5-5 · 服务方回报的档位","detailTone":"sub","value":"1 小时","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null}]},{"kind":"section","title":"没命中的钱花在哪"},{"kind":"card","rows":[{"title":"缓存过期","titleTone":"ink","detail":"1 次 · 内容没变，缓存没留住","detailTone":"sub","value":"$0.26","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":{"screen":"miss","target":"expired"},"reveal":null},{"title":"发过的内容被改写","titleTone":"ink","detail":"1 次 · 清理旧工具结果、压缩之后","detailTone":"sub","value":"$0.11","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":{"screen":"miss","target":"rewritten"},"reveal":null},{"title":"换了模型、工具、系统提示或设置","titleTone":"ink","detail":"0 次 · 缓存按模型和开头各算各的","detailTone":"sub","value":"$0.00","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null},{"title":"压缩请求没读到缓存","titleTone":"ink","detail":"1 次 · 压缩对话时的总结请求","detailTone":"sub","value":"$0.31","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":{"screen":"miss","target":"compaction"},"reveal":null},{"title":"第一次发的新内容","titleTone":"ink","detail":"追加在末尾，本来就没法命中","detailTone":"sub","value":"$0.55","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null}]},{"kind":"section","title":"保活"},{"kind":"card","rows":[{"title":"两轮之间续缓存","titleTone":"ink","detail":"1 次 · 每次读一遍、只要 1 个 token 的回答","detailTone":"sub","value":"$0.01","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null}]},{"kind":"card","rows":[{"title":"发给模型的内容装了什么","titleTone":"ink","detail":null,"detailTone":"sub","value":"6.8 万","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":{"screen":"context","target":null},"reveal":null}]}]}}
    """#

    static let developerCacheClean = #"""
    {"payload":{"screen":"cache","target":null,"title":"缓存","range":{"from":1796612400000,"to":1797217200000},"blocks":[{"kind":"headline","items":[{"value":"88%","valueTone":"ink","label":"命中率","sub":"目标 ≥ 85%","subTone":"sub"},{"value":"$0.00","valueTone":"ink","label":"可以避免的重算","sub":"目标 $0","subTone":"sub"}]},{"kind":"timeline","title":null,"header":null,"from":1796612400000,"to":1797217200000,"points":[{"t":1796612400000,"v":null},{"t":1796698800000,"v":null},{"t":1796785200000,"v":null},{"t":1796871600000,"v":null},{"t":1796958000000,"v":null},{"t":1797044400000,"v":null},{"t":1797130800000,"v":0.8776881720430108},{"t":1797217200000,"v":null}],"dots":true,"minimum":0,"maximum":1,"target":0.85,"redBelow":0.85,"redAbove":null,"format":"percent","deploys":[]},{"kind":"card","rows":[{"title":"缓存能留多久","titleTone":"ink","detail":"claude-sonnet-5-5 · 服务方回报的档位","detailTone":"sub","value":"1 小时","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null}]},{"kind":"section","title":"没命中的钱花在哪"},{"kind":"card","rows":[{"title":"缓存过期","titleTone":"ink","detail":"0 次 · 内容没变，缓存没留住","detailTone":"sub","value":"$0.00","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null},{"title":"发过的内容被改写","titleTone":"ink","detail":"0 次 · 清理旧工具结果、压缩之后","detailTone":"sub","value":"$0.00","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null},{"title":"换了模型、工具、系统提示或设置","titleTone":"ink","detail":"0 次 · 缓存按模型和开头各算各的","detailTone":"sub","value":"$0.00","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null},{"title":"压缩请求没读到缓存","titleTone":"ink","detail":"0 次 · 压缩对话时的总结请求","detailTone":"sub","value":"$0.00","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null},{"title":"第一次发的新内容","titleTone":"ink","detail":"追加在末尾，本来就没法命中","detailTone":"sub","value":"$0.09","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null}]},{"kind":"card","rows":[{"title":"发给模型的内容装了什么","titleTone":"ink","detail":null,"detailTone":"sub","value":"6.2 万","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":{"screen":"context","target":null},"reveal":null}]}]}}
    """#

    static let developerMiss = #"""
    {"payload":{"screen":"miss","target":"expired","title":"缓存过期","range":{"from":1796612400000,"to":1797217200000},"blocks":[{"kind":"headline","items":[{"value":"$0.26","valueTone":"red","label":"缓存过期","sub":"1 次调用 · 重算 6.6 万 token","subTone":"sub"}]},{"kind":"section","title":"每一次，从新到旧"},{"kind":"card","rows":[{"title":"12-13 11:10 · 重算 6.6 万","titleTone":"ink","detail":"离上一次 90.0 分钟 · claude-sonnet-5-5","detailTone":"sub","value":"$0.26","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":{"screen":"misscall","target":"run:c4|c4|run:c3|c3"},"reveal":null}]}]}}
    """#

    static let developerMissCall = #"""
    {"payload":{"screen":"misscall","target":"run:second|b1|run:first|a1","title":"这一次为什么没命中","range":null,"blocks":[{"kind":"pairs","pairs":[{"key":"这一次","value":"12-14 10:02:01","valueTone":"ink"},{"key":"模型","value":"deepseek","valueTone":"ink"},{"key":"发了","value":"1.2 万 token","valueTone":"ink"},{"key":"命中缓存","value":"0","valueTone":"red"}]},{"kind":"section","title":"上一次调用"},{"kind":"pairs","pairs":[{"key":"时间","value":"12-14 10:00:01 · 2.0 分钟前","valueTone":"ink"},{"key":"模型","value":"deepseek","valueTone":"ink"},{"key":"发了","value":"1 万 token","valueTone":"ink"},{"key":"命中缓存","value":"0%","valueTone":"ink"}]},{"kind":"section","title":"从哪一段开始不一样"},{"kind":"card","rows":[{"title":"工具定义","titleTone":"ink","detail":null,"detailTone":"sub","value":"一样","valueTone":"sub","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null},{"title":"系统提示","titleTone":"ink","detail":null,"detailTone":"sub","value":"一样","valueTone":"sub","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null},{"title":"以前的对话","titleTone":"ink","detail":null,"detailTone":"sub","value":"一样","valueTone":"sub","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null},{"title":"这一轮附上的资料第 1 项 · 时间","titleTone":"ink","detail":null,"detailTone":"sub","value":"变了","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null},{"title":"之后的 1 项","titleTone":"ink","detail":null,"detailTone":"sub","value":"跟着重算","valueTone":"sub","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null}]},{"kind":"section","title":"变了什么"},{"kind":"text","label":"上一次","body":"现在是 2026-12-14 10:00:00，东京晴","style":"mono","mark":{"start":19,"length":1}},{"kind":"text","label":"这一次","body":"现在是 2026-12-14 10:02:00，东京晴","style":"mono","mark":{"start":19,"length":1}},{"kind":"card","rows":[{"title":"这一轮的瀑布图","titleTone":"ink","detail":null,"detailTone":"sub","value":null,"valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":{"screen":"run","target":"run:second"},"reveal":null}]}]}}
    """#

    static let developerContext = #"""
    {"payload":{"screen":"context","target":null,"title":"发给模型的内容","range":{"from":1796612400000,"to":1797217200000},"blocks":[{"kind":"headline","items":[{"value":"1.1 万","valueTone":"ink","label":"每轮开头发给模型的 token","sub":"最大一轮 1.2 万","subTone":"sub"}]},{"kind":"timeline","title":null,"header":null,"from":1796612400000,"to":1797217200000,"points":[{"t":1796612400000,"v":null},{"t":1796698800000,"v":null},{"t":1796785200000,"v":null},{"t":1796871600000,"v":null},{"t":1796958000000,"v":null},{"t":1797044400000,"v":null},{"t":1797130800000,"v":null},{"t":1797217200000,"v":11000}],"dots":true,"minimum":0,"maximum":12000,"target":null,"redBelow":null,"redAbove":null,"format":"tokens","deploys":[]},{"kind":"section","title":"最近一轮开头的上下文占用"},{"kind":"context","used":"10%","total":"已用 · 1.2 万 / 11.5 万","parts":[{"swatch":"tools","name":"工具定义","count":"1 个","tokens":"1.1 万","share":"9.8%","width":0.09755161830357142,"mark":"full","items":[{"name":"web_search","tokens":"1.1 万","share":"9.8%","mark":null,"open":{"screen":"text","target":"run:second|2|p.b71d677d71daccad6738482c1590ed28"}}]},{"swatch":"system","name":"系统提示","count":"1 节","tokens":"240","share":"0.2%","width":0.0020926339285714285,"mark":"full","items":[{"name":"你是谁","tokens":"240","share":"0.2%","mark":null,"open":{"screen":"text","target":"run:second|2|p.1fdfb617fd98f2d3085eb0a0f26e6169"}}]},{"swatch":"history","name":"以前的对话","count":null,"tokens":"93","share":"<0.1%","width":0.0008108956473214286,"mark":"full","items":[{"name":"你说的话","tokens":"93","share":"<0.1%","mark":null,"open":{"screen":"text","target":"run:second|2|h.owner"}}]},{"swatch":"materials","name":"这一轮附上的资料","count":null,"tokens":"360","share":"0.3%","width":0.003138950892857143,"mark":"full","items":[{"name":"时间","tokens":"360","share":"0.3%","mark":null,"open":{"screen":"text","target":"run:second|2|p.9775c65d089206aaa3f9fa37caecb97d"}}]},{"swatch":"message","name":"这一轮说的话","count":null,"tokens":"120","share":"0.1%","width":0.0010463169642857143,"mark":"full","items":[{"name":"你这一轮说的话","tokens":"120","share":"0.1%","mark":null,"open":{"screen":"text","target":"run:second|2|p.c7dd7b4466abdab196890ebd6b3de122"}}]}],"free":{"tokens":"10.3 万","share":"90%"},"lines":[{"key":"超过这个数，先清掉较早的工具结果","value":"7.6 万"},{"key":"到这个数，自动压缩成摘要","value":"11.5 万"},{"key":"这个对话上次压缩","value":"还没压缩过"}]},{"kind":"section","title":"最大的几轮"},{"kind":"card","rows":[{"title":"12-14 10:02 对话","titleTone":"ink","detail":null,"detailTone":"sub","value":"1.2 万","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":{"screen":"run","target":"run:second"},"reveal":null},{"title":"12-14 10:00 对话","titleTone":"ink","detail":null,"detailTone":"sub","value":"1 万","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":{"screen":"run","target":"run:first"},"reveal":null}]}]}}
    """#

    static let developerTools = #"""
    {"payload":{"screen":"tools","target":null,"title":"工具","range":{"from":1796612400000,"to":1797217200000},"blocks":[{"kind":"headline","items":[{"value":"1 次","valueTone":"ink","label":"工具调用出错 · 共 3 次","sub":null,"subTone":"sub"}]},{"kind":"section","title":"按工具"},{"kind":"card","rows":[{"title":"web_search","titleTone":"ink","detail":"2 次 · 一般 0.6 秒","detailTone":"sub","value":"出错 1","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null},{"title":"bash","titleTone":"ink","detail":"1 次 · 一般 6.0 秒","detailTone":"sub","value":null,"valueTone":"red","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null}]},{"kind":"section","title":"出错的轮次"},{"kind":"card","rows":[{"title":"对话","titleTone":"ink","detail":"12-14 10:02 · 对话 · 工具 1 次","detailTone":"sub","value":"失败、工具出错","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":{"screen":"run","target":"run:second"},"reveal":null}]}]}}
    """#

    static let developerQuality = #"""
    {"payload":{"screen":"quality","target":null,"title":"你叫停或拒绝","range":{"from":1796612400000,"to":1797217200000},"blocks":[{"kind":"headline","items":[{"value":"1 / 2 轮","valueTone":"ink","label":"对话里你叫停或拒绝","sub":null,"subTone":"sub"}]},{"kind":"section","title":"这几轮"},{"kind":"card","rows":[{"title":"对话","titleTone":"ink","detail":"12-14 10:00 · 对话 · 工具 2 次","detailTone":"sub","value":"你叫停","valueTone":"sub","compare":null,"swatch":null,"spark":null,"open":{"screen":"run","target":"run:first"},"reveal":null}]}]}}
    """#

    static let developerMoney = #"""
    {"payload":{"screen":"money","target":null,"title":"花费","range":{"from":1796612400000,"to":1797217200000},"blocks":[{"kind":"headline","items":[{"value":"$0.00","valueTone":"ink","label":"本月到昨天","sub":null,"subTone":"sub"},{"value":"$0.00","valueTone":"sub","label":"月底预计","sub":null,"subTone":"sub"}]},{"kind":"budget","days":31,"actual":[{"day":0,"micros":0},{"day":1,"micros":0},{"day":2,"micros":0},{"day":3,"micros":0},{"day":4,"micros":0},{"day":5,"micros":0},{"day":6,"micros":0},{"day":7,"micros":0},{"day":8,"micros":0},{"day":9,"micros":0},{"day":10,"micros":0},{"day":11,"micros":0},{"day":12,"micros":0},{"day":13,"micros":0}],"forecast":[{"day":13,"micros":0},{"day":31,"micros":0}],"capMicros":155000000,"capRed":false,"labels":[{"day":0,"label":"12-01"},{"day":13,"label":"12-13"},{"day":31,"label":"12-31"}]},{"kind":"card","rows":[{"title":"一共","titleTone":"ink","detail":null,"detailTone":"sub","value":"$0.09","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null},{"title":"每轮平均","titleTone":"ink","detail":null,"detailTone":"sub","value":"$0.045","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null}]},{"kind":"section","title":"token"},{"kind":"card","rows":[{"title":"输入","titleTone":"ink","detail":null,"detailTone":"sub","value":"2.3 万","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null},{"title":"缓存输入","titleTone":"ink","detail":null,"detailTone":"sub","value":"1.2 万","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null},{"title":"输出","titleTone":"ink","detail":null,"detailTone":"sub","value":"300","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null}]},{"kind":"section","title":"谁触发的"},{"kind":"card","rows":[{"title":"你发起的对话","titleTone":"ink","detail":null,"detailTone":"sub","value":"$0.09","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null},{"title":"收件箱和定时自动跑的","titleTone":"ink","detail":null,"detailTone":"sub","value":"$0.00","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null}]},{"kind":"section","title":"最贵的几轮"},{"kind":"card","rows":[{"title":"对话","titleTone":"ink","detail":"12-14 10:02 · 你发起的 · 失败","detailTone":"red","value":"$0.06","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":{"screen":"run","target":"run:second"},"reveal":null},{"title":"对话","titleTone":"ink","detail":"12-14 10:00 · 你发起的","detailTone":"sub","value":"$0.03","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":{"screen":"run","target":"run:first"},"reveal":null}]},{"kind":"section","title":"白花的钱"},{"kind":"card","rows":[{"title":"缓存可以避免的重算","titleTone":"ink","detail":null,"detailTone":"sub","value":"$0.02","valueTone":"red","compare":null,"swatch":null,"spark":null,"open":{"screen":"cache","target":null},"reveal":null},{"title":"失败的轮次花掉的","titleTone":"ink","detail":"失败了，钱已经花了","detailTone":"sub","value":"$0.06","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null}]},{"kind":"section","title":"按模型"},{"kind":"card","rows":[{"title":"deepseek-primary","titleTone":"ink","detail":null,"detailTone":"sub","value":"$0.09","valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null,"reveal":null}]}]}}
    """#

    static let developerRun = #"""
    {"payload":{"screen":"run","target":"run:weather","title":"这一轮","range":null,"blocks":[{"kind":"text","label":"问题","body":"明天适合去镰仓吗？\n顺便记到日历","style":"answer"},{"kind":"text","label":"结果 · 完成","body":"明天晴，适合去。已经记到日历。","style":"answer"},{"kind":"stack","head":{"left":"用时 9.0 秒","right":"花费 $0.0013"},"bars":[{"label":null,"total":null,"spoken":"用时 9.0 秒：模型 5.0 秒，工具 1.5 秒，准备 1.0 秒","scale":1,"segments":[{"swatch":"model","share":0.5555555555555556},{"swatch":"tool","share":0.16666666666666666},{"swatch":"prep","share":0.1111111111111111}]}],"legend":[{"swatch":"model","label":"模型 5.0 秒"},{"swatch":"tool","label":"工具 1.5 秒"},{"swatch":"prep","label":"准备 1.0 秒"}],"caption":"另外等你批准 1.0 秒，不算进用时"},{"kind":"pairs","pairs":[{"key":"开始","value":"12-14 10:00:00","valueTone":"ink"},{"key":"模型调用","value":"2 次 · 第 6.0 秒 开始出回答","valueTone":"ink"},{"key":"版本","value":"版本没记下","valueTone":"ink"}]},{"kind":"section","title":"瀑布图 · 点任一行看详情"},{"kind":"waterfall","ticks":[{"at":0,"label":"0s"},{"at":0.5341880341880342,"label":"5s"}],"rows":[{"name":"准备","sub":null,"depth":0,"bars":[{"left":0,"width":0.10683760683760683,"swatch":"prep","hatched":false}],"marks":[],"label":"1.0 秒","open":{"screen":"step","target":"run:weather|0"}},{"name":"找记忆和以前的对话","sub":null,"depth":1,"bars":[{"left":0.010683760683760684,"width":0.042735042735042736,"swatch":"prep","hatched":false}],"marks":[],"label":"400 毫秒","open":{"screen":"step","target":"run:weather|1"}},{"name":"挑记忆、拼上下文","sub":null,"depth":1,"bars":[{"left":0.053418803418803416,"width":0.032051282051282055,"swatch":"prep","hatched":false}],"marks":[],"label":"300 毫秒","open":{"screen":"step","target":"run:weather|2"}},{"name":"模型 第 1 次","sub":"调用 web_search","depth":0,"bars":[{"left":0.10683760683760683,"width":0.2136752136752137,"swatch":"model","hatched":false}],"marks":[0.19230769230769232],"label":"2.0 秒 · 1 万 token · 命中 90%","open":{"screen":"step","target":"run:weather|3"}},{"name":"web_search","sub":null,"depth":0,"bars":[{"left":0.32051282051282054,"width":0.19871794871794873,"swatch":"tool","hatched":false},{"left":0.37393162393162394,"width":0.038461538461538464,"swatch":"wait","hatched":true}],"marks":[],"label":"1.5 秒 · 等你 1.0 秒","open":{"screen":"step","target":"run:weather|4"}},{"name":"模型 第 2 次","sub":"写回答","depth":0,"bars":[{"left":0.5726495726495726,"width":0.3205128205128206,"swatch":"model","hatched":false}],"marks":[0.6794871794871795],"label":"3.0 秒 · 1 万 token · 命中 99%","open":{"screen":"step","target":"run:weather|5"}}],"legend":[]},{"kind":"section","title":"这一轮的钱花在哪"},{"kind":"pairs","pairs":[{"key":"输入一共","value":"20,000 token","valueTone":"ink"},{"key":"其中缓存命中","value":"95%","valueTone":"ink"},{"key":"白算（全价重算）","value":"1,100 token","valueTone":"ink"}]},{"kind":"section","title":"上下文占用 · 模型 第 2 次"},{"kind":"context","used":"9%","total":"已用 · 1 万 / 11.5 万","parts":[{"swatch":"tools","name":"工具定义","count":"1 个","tokens":"5,742","share":"5.0%","width":0.05006626674107143,"mark":"hit","items":[{"name":"web_search","tokens":"5,742","share":"5.0%","mark":null,"open":{"screen":"text","target":"run:weather|5|p.b71d677d71daccad6738482c1590ed28"}}]},{"swatch":"system","name":"系统提示","count":"1 节","tokens":"3,691","share":"3.2%","width":0.03218296595982143,"mark":"hit","items":[{"name":"你是谁","tokens":"3,691","share":"3.2%","mark":null,"open":{"screen":"text","target":"run:weather|5|p.a166fd86d5777335f9ee9dd6eef84aad"}}]},{"swatch":"history","name":"以前的对话","count":null,"tokens":"1,060","share":"0.9%","width":0.009242466517857142,"mark":"hit","items":[{"name":"以前各轮附的资料","tokens":"986","share":"0.9%","width":0.930188679245283,"mark":null,"open":null,"items":[{"name":"运行环境说明","tokens":"838","share":"0.7%","width":0.8498985801217038,"mark":null,"open":{"screen":"text","target":"run:weather|5|h.material.runtime-environment"}},{"name":"时间","tokens":"148","share":"0.1%","width":0.15010141987829614,"mark":null,"open":{"screen":"text","target":"run:weather|5|h.material.time"}}]},{"name":"你说的话","tokens":"43","share":"<0.1%","width":0.040566037735849055,"mark":null,"open":{"screen":"text","target":"run:weather|5|h.owner"},"items":[]},{"name":"Himawari 回的话","tokens":"31","share":"<0.1%","width":0.029245283018867925,"mark":null,"open":{"screen":"text","target":"run:weather|5|h.assistant"},"items":[]}]},{"swatch":"materials","name":"这一轮附上的资料","count":null,"tokens":"137","share":"0.1%","width":0.0011945452008928572,"mark":"hit","items":[{"name":"时间","tokens":"137","share":"0.1%","mark":null,"open":{"screen":"text","target":"run:weather|5|p.ec0cca4d419bfe110b7f77b61a400ace"}}]},{"swatch":"message","name":"这一轮说的话","count":null,"tokens":"109","share":"<0.1%","width":0.0009504045758928571,"mark":"hit","items":[{"name":"你这一轮说的话","tokens":"109","share":"<0.1%","mark":null,"open":{"screen":"text","target":"run:weather|5|p.2cb720c974e1989b44e9a9659029131d"}}]},{"swatch":"steps","name":"这一轮里前几步","count":null,"tokens":"239","share":"0.2%","width":0.0020839146205357145,"mark":"partial","items":[{"name":"调用 web_search","tokens":"137","share":"0.1%","mark":"hit","open":{"screen":"text","target":"run:weather|5|p.1d83e27e2be07eaabceaa7d2cba79ed5"}},{"name":"web_search 的结果","tokens":"103","share":"<0.1%","mark":"partial","open":{"screen":"text","target":"run:weather|5|p.a780c92b5ee3e16681b7ae168c2234d4"}}]}],"free":{"tokens":"10.5 万","share":"91%"},"lines":[{"key":"超过这个数，先清掉较早的工具结果","value":"7.6 万"},{"key":"到这个数，自动压缩成摘要","value":"11.5 万"},{"key":"这个对话上次压缩","value":"还没压缩过"}]}]}}
    """#

    static let developerModelStep = #"""
    {"payload":{"screen":"step","target":"run:weather|3","title":"模型 第 1 次","range":null,"blocks":[{"kind":"pairs","pairs":[{"key":"类型","value":"模型调用","valueTone":"ink"},{"key":"开始于","value":"第 1.0 秒","valueTone":"ink"},{"key":"用时","value":"2.0 秒","valueTone":"ink"},{"key":"出第一个字","value":"800 毫秒","valueTone":"ink"},{"key":"模型","value":"deepseek","valueTone":"ink"},{"key":"输入 token","value":"10,000","valueTone":"ink"},{"key":"其中缓存命中","value":"9,000（90%）","valueTone":"ink"},{"key":"输出 token","value":"80","valueTone":"ink"},{"key":"花费","value":"$0.0006","valueTone":"ink"}]},{"kind":"section","title":"上下文占用 · 按发送顺序"},{"kind":"context","used":"9%","total":"已用 · 1 万 / 11.5 万","parts":[{"swatch":"tools","name":"工具定义","count":"1 个","tokens":"5,882","share":"5.1%","width":0.05128696986607143,"mark":"hit","items":[{"name":"web_search","tokens":"5,882","share":"5.1%","mark":null,"open":{"screen":"text","target":"run:weather|3|p.b71d677d71daccad6738482c1590ed28"}}]},{"swatch":"system","name":"系统提示","count":"1 节","tokens":"3,782","share":"3.3%","width":0.03297642299107143,"mark":"partial","items":[{"name":"你是谁","tokens":"3,782","share":"3.3%","mark":"partial","open":{"screen":"text","target":"run:weather|3|p.a166fd86d5777335f9ee9dd6eef84aad"}}]},{"swatch":"history","name":"以前的对话","count":null,"tokens":"1,083","share":"0.9%","width":0.009443010602678572,"mark":"partial","items":[{"name":"以前各轮附的资料","tokens":"1,008","share":"0.9%","width":0.9307479224376731,"mark":"partial","open":null,"items":[{"name":"运行环境说明","tokens":"856","share":"0.7%","width":0.8492063492063492,"mark":"partial","open":{"screen":"text","target":"run:weather|3|h.material.runtime-environment"}},{"name":"时间","tokens":"151","share":"0.1%","width":0.1498015873015873,"mark":"full","open":{"screen":"text","target":"run:weather|3|h.material.time"}}]},{"name":"你说的话","tokens":"44","share":"<0.1%","width":0.040627885503231764,"mark":"full","open":{"screen":"text","target":"run:weather|3|h.owner"},"items":[]},{"name":"Himawari 回的话","tokens":"31","share":"<0.1%","width":0.028624192059095107,"mark":"full","open":{"screen":"text","target":"run:weather|3|h.assistant"},"items":[]}]},{"swatch":"materials","name":"这一轮附上的资料","count":null,"tokens":"140","share":"0.1%","width":0.001220703125,"mark":"full","items":[{"name":"时间","tokens":"140","share":"0.1%","mark":null,"open":{"screen":"text","target":"run:weather|3|p.ec0cca4d419bfe110b7f77b61a400ace"}}]},{"swatch":"message","name":"这一轮说的话","count":null,"tokens":"112","share":"<0.1%","width":0.0009765625,"mark":"full","items":[{"name":"你这一轮说的话","tokens":"112","share":"<0.1%","mark":null,"open":{"screen":"text","target":"run:weather|3|p.2cb720c974e1989b44e9a9659029131d"}}]}],"free":{"tokens":"10.5 万","share":"91%"},"lines":[{"key":"超过这个数，先清掉较早的工具结果","value":"7.6 万"},{"key":"到这个数，自动压缩成摘要","value":"11.5 万"},{"key":"这个对话上次压缩","value":"还没压缩过"}]},{"kind":"section","title":"模型回的"},{"kind":"text","label":null,"body":"{\"query\":\"鎌倉 天気 明日\"}","style":"mono"}]}}
    """#

    static let developerModelStepToolsAppended = #"""
    {"payload":{"screen":"step","target":"run:tools-appended|5","title":"模型 第 2 次","range":null,"blocks":[{"kind":"pairs","pairs":[{"key":"类型","value":"模型调用","valueTone":"ink"},{"key":"开始于","value":"第 5.0 秒","valueTone":"ink"},{"key":"用时","value":"3.0 秒","valueTone":"ink"},{"key":"出第一个字","value":"1.0 秒","valueTone":"ink"},{"key":"模型","value":"claude-sonnet-5-5","valueTone":"ink"},{"key":"输入 token","value":"52,000","valueTone":"ink"},{"key":"其中缓存命中","value":"46,000（88%）","valueTone":"ink"},{"key":"输出 token","value":"80","valueTone":"ink"},{"key":"花费","value":"$0.0007","valueTone":"ink"}]},{"kind":"section","title":"上下文占用 · 按发送顺序"},{"kind":"context","used":"35%","total":"已用 · 5.2 万 / 15 万","parts":[{"swatch":"tools","name":"工具定义","count":"常驻 8 个","facts":[{"key":"加载方式","value":"追加在末尾"},{"key":"这一代因加载重写过","value":"0 次"}],"note":"搜到后追加在对话末尾，开头的工具列表不动（这个模型的接口能在对话中途加工具）。常驻名单在换新一代时按用量和这个模型的价格算。","tokens":"1 万","share":"6.9%","width":0.06932666666666666,"mark":"hit","items":[{"name":"mail_read","note":"30 天里 15 轮用过","tokens":"2,750","share":"1.8%","width":0.26444850466391,"mark":null,"open":{"screen":"text","target":"run:tools-appended|5|p.12dc550a411495733a62c86f3beb635a"},"items":[]},{"name":"user_notify","note":"30 天里 16 轮用过","tokens":"2,059","share":"1.4%","width":0.19799980767381478,"mark":null,"open":{"screen":"text","target":"run:tools-appended|5|p.184111917454912d0e9886f6760e8be0"},"items":[]},{"name":"bash","note":"30 天里 19 轮用过","tokens":"1,369","share":"0.9%","width":0.13164727377632465,"mark":null,"open":{"screen":"text","target":"run:tools-appended|5|p.4f3059e247c525cbb3912505963a637b"},"items":[]},{"name":"web_fetch","note":"30 天里 8 轮用过","tokens":"1,149","share":"0.8%","width":0.11049139340321185,"mark":null,"open":{"screen":"text","target":"run:tools-appended|5|p.b79de034dbdfcc00f8151b05ddf46304"},"items":[]},{"name":"web_search","note":"30 天里 34 轮用过","tokens":"862","share":"0.6%","width":0.08289258582556015,"mark":null,"open":{"screen":"text","target":"run:tools-appended|5|p.38a8dff05011eff9dd7756eb5dab72f1"},"items":[]},{"name":"write","note":"30 天里 9 轮用过","tokens":"841","share":"0.6%","width":0.08087316088085393,"mark":null,"open":{"screen":"text","target":"run:tools-appended|5|p.961a4afd2d7acfb4d89f055ceeb32df1"},"items":[]},{"name":"tool_result_get","note":"30 天里 7 轮用过","tokens":"440","share":"0.3%","width":0.0423117607462256,"mark":null,"open":{"screen":"text","target":"run:tools-appended|5|p.18e412986b90b59cab561e08b1bd46ab"},"items":[]},{"name":"tool_search","note":"找工具，永远常驻","tokens":"813","share":"0.5%","width":0.0781805942879123,"mark":null,"open":{"screen":"text","target":"run:tools-appended|5|p.faf21e50613b4024ee73d2506da348f7"},"items":[]},{"name":"给追加工具留的占位","note":"模型看不到","tokens":"116","share":"<0.1%","width":0.01115491874218675,"mark":null,"open":{"screen":"text","target":"run:tools-appended|5|p.42f2d97335669f86846b721a8aa58551"},"items":[]},{"name":"可按需加载 10 个","note":"不占上下文","tokens":"2.6 万","share":"0%","width":0,"mark":null,"open":null,"items":[{"name":"browser","note":"30 天里 6 轮用过","tokens":"6,421","share":"0%","width":0,"mark":null,"open":null},{"name":"rule_create","note":"30 天里 0 轮用过","tokens":"4,633","share":"0%","width":0,"mark":null,"open":null},{"name":"mail_send","note":"30 天里 4 轮用过","tokens":"2,938","share":"0%","width":0,"mark":null,"open":null},{"name":"reply_options_create","note":"30 天里 2 轮用过","tokens":"2,797","share":"0%","width":0,"mark":null,"open":null},{"name":"scheduled_task_create","note":"30 天里 0 轮用过","tokens":"2,316","share":"0%","width":0,"mark":null,"open":null},{"name":"condition_task_create","note":"30 天里 0 轮用过","tokens":"2,160","share":"0%","width":0,"mark":null,"open":null},{"name":"grep","note":"30 天里 0 轮用过","tokens":"1,367","share":"0%","width":0,"mark":null,"open":null},{"name":"settings_change","note":"30 天里 0 轮用过","tokens":"1,255","share":"0%","width":0,"mark":null,"open":null},{"name":"skill","note":"30 天里 1 轮用过","tokens":"1,209","share":"0%","width":0,"mark":null,"open":null},{"name":"reminder_list","note":"30 天里 1 轮用过","tokens":"606","share":"0%","width":0,"mark":null,"open":null}]}]},{"swatch":"system","name":"系统提示","count":"1 节","facts":[],"note":null,"tokens":"1.3 万","share":"8.7%","width":0.08651333333333333,"mark":"hit","items":[{"name":"你是谁","note":null,"tokens":"1.3 万","share":"8.7%","width":1,"mark":null,"open":{"screen":"text","target":"run:tools-appended|5|p.81df3f288aacabb48de846b48366ab95"},"items":[]}]},{"swatch":"history","name":"以前的对话","count":null,"facts":[],"note":null,"tokens":"2.6 万","share":"17%","width":0.17431333333333332,"mark":"partial","items":[{"name":"Himawari 回的话","note":null,"tokens":"1.7 万","share":"12%","width":0.6666539182315371,"mark":"hit","open":{"screen":"text","target":"run:tools-appended|5|h.assistant"},"items":[]},{"name":"以前各轮附的资料","note":null,"tokens":"5,036","share":"3.4%","width":0.19260335793781314,"mark":"hit","open":null,"items":[{"name":"运行环境说明","note":null,"tokens":"5,036","share":"3.4%","width":1,"mark":null,"open":{"screen":"text","target":"run:tools-appended|5|h.material.runtime-environment"}}]},{"name":"你说的话","note":null,"tokens":"3,680","share":"2.5%","width":0.14074272383064979,"mark":"partial","open":{"screen":"text","target":"run:tools-appended|5|h.owner"},"items":[]}]},{"swatch":"materials","name":"这一轮附上的资料","count":null,"facts":[],"note":null,"tokens":"39","share":"<0.1%","width":0.00026,"mark":"full","items":[{"name":"时间","note":null,"tokens":"39","share":"<0.1%","width":1,"mark":null,"open":{"screen":"text","target":"run:tools-appended|5|p.ec0cca4d419bfe110b7f77b61a400ace"},"items":[]}]},{"swatch":"message","name":"这一轮说的话","count":null,"facts":[],"note":null,"tokens":"31","share":"<0.1%","width":0.00020666666666666666,"mark":"full","items":[{"name":"你这一轮说的话","note":null,"tokens":"31","share":"<0.1%","width":1,"mark":null,"open":{"screen":"text","target":"run:tools-appended|5|p.2cb720c974e1989b44e9a9659029131d"},"items":[]}]},{"swatch":"steps","name":"这一轮里前几步","count":null,"facts":[],"note":null,"tokens":"2,407","share":"1.6%","width":0.016046666666666667,"mark":"full","items":[{"name":"调用 tool_search","note":null,"tokens":"31","share":"<0.1%","width":0.012879102617366016,"mark":null,"open":{"screen":"text","target":"run:tools-appended|5|p.7289f3bcf959b2ed1be124cb351c519b"},"items":[]},{"name":"tool_search 的结果","note":null,"tokens":"60","share":"<0.1%","width":0.024927295388450354,"mark":null,"open":{"screen":"text","target":"run:tools-appended|5|p.21732ae90a62a395d769ca26afe75e72"},"items":[]},{"name":"加载进来的工具 scheduled_task_create","note":null,"tokens":"2,316","share":"1.5%","width":0.9621936019941836,"mark":null,"open":{"screen":"text","target":"run:tools-appended|5|p.c3d270ce666fd28351320d197b3dbe53"},"items":[]}]}],"free":{"tokens":"9.8 万","share":"65%"},"lines":[{"key":"超过这个数，先清掉较早的工具结果","value":"10 万"},{"key":"到这个数，自动压缩成摘要","value":"15 万"},{"key":"这个对话上次压缩","value":"还没压缩过"}]},{"kind":"section","title":"模型回的"},{"kind":"text","label":null,"body":"明天晴，适合去。已经记到日历。","style":"mono","mark":null}]}}
    """#

    static let developerModelStepToolsMerged = #"""
    {"payload":{"screen":"step","target":"run:tools-merged|5","title":"模型 第 2 次","range":null,"blocks":[{"kind":"pairs","pairs":[{"key":"类型","value":"模型调用","valueTone":"ink"},{"key":"开始于","value":"第 5.0 秒","valueTone":"ink"},{"key":"用时","value":"3.0 秒","valueTone":"ink"},{"key":"出第一个字","value":"1.0 秒","valueTone":"ink"},{"key":"模型","value":"deepseek-v4.1-flash","valueTone":"ink"},{"key":"输入 token","value":"52,000","valueTone":"ink"},{"key":"其中缓存命中","value":"46,000（88%）","valueTone":"ink"},{"key":"输出 token","value":"80","valueTone":"ink"},{"key":"花费","value":"$0.0007","valueTone":"ink"}]},{"kind":"section","title":"上下文占用 · 按发送顺序"},{"kind":"context","used":"35%","total":"已用 · 5.2 万 / 15 万","parts":[{"swatch":"tools","name":"工具定义","count":"常驻 13 个 + 这一代加载 1 个","facts":[{"key":"加载方式","value":"并进列表"},{"key":"这一代因加载重写过","value":"1 次"}],"note":"搜到后从下一次调用起并进工具列表，这一代里只增不减（这个模型的接口不能在对话中途加工具）。常驻名单在换新一代时按用量和这个模型的价格算。","tokens":"2.1 万","share":"14%","width":0.13986666666666667,"mark":"hit","items":[{"name":"browser","note":"30 天里 6 轮用过","tokens":"5,070","share":"3.4%","width":0.24165872259294566,"mark":null,"open":{"screen":"text","target":"run:tools-merged|5|p.90372eb396f3df397bc02526cf0c8d9f"},"items":[]},{"name":"mail_send","note":"30 天里 4 轮用过","tokens":"2,320","share":"1.5%","width":0.11058150619637751,"mark":null,"open":{"screen":"text","target":"run:tools-merged|5|p.07d2d17b3a635668bd87952b9d9e5aa6"},"items":[]},{"name":"reply_options_create","note":"30 天里 2 轮用过","tokens":"2,208","share":"1.5%","width":0.10524308865586272,"mark":null,"open":{"screen":"text","target":"run:tools-merged|5|p.726660b40bacaf1171471b7eb137e5db"},"items":[]},{"name":"mail_read","note":"30 天里 15 轮用过","tokens":"2,172","share":"1.4%","width":0.10352716873212583,"mark":null,"open":{"screen":"text","target":"run:tools-merged|5|p.12dc550a411495733a62c86f3beb635a"},"items":[]},{"name":"user_notify","note":"30 天里 16 轮用过","tokens":"1,626","share":"1.1%","width":0.0775023832221163,"mark":null,"open":{"screen":"text","target":"run:tools-merged|5|p.184111917454912d0e9886f6760e8be0"},"items":[]},{"name":"bash","note":"30 天里 19 轮用过","tokens":"1,081","share":"0.7%","width":0.051525262154432795,"mark":null,"open":{"screen":"text","target":"run:tools-merged|5|p.4f3059e247c525cbb3912505963a637b"},"items":[]},{"name":"web_fetch","note":"30 天里 8 轮用过","tokens":"907","share":"0.6%","width":0.04323164918970448,"mark":null,"open":{"screen":"text","target":"run:tools-merged|5|p.b79de034dbdfcc00f8151b05ddf46304"},"items":[]},{"name":"web_search","note":"30 天里 34 轮用过","tokens":"681","share":"0.5%","width":0.03245948522402288,"mark":null,"open":{"screen":"text","target":"run:tools-merged|5|p.38a8dff05011eff9dd7756eb5dab72f1"},"items":[]},{"name":"write","note":"30 天里 9 轮用过","tokens":"664","share":"0.4%","width":0.031649189704480454,"mark":null,"open":{"screen":"text","target":"run:tools-merged|5|p.961a4afd2d7acfb4d89f055ceeb32df1"},"items":[]},{"name":"skill","note":"30 天里 1 轮用过","tokens":"954","share":"0.6%","width":0.045471877979027645,"mark":null,"open":{"screen":"text","target":"run:tools-merged|5|p.3f0a6d959ed51097ac5efd60cefe6b68"},"items":[]},{"name":"reminder_list","note":"30 天里 1 轮用过","tokens":"479","share":"0.3%","width":0.022831267874165874,"mark":null,"open":{"screen":"text","target":"run:tools-merged|5|p.fd7e7b22b6ab2b5ff02bc57d5dc19495"},"items":[]},{"name":"tool_result_get","note":"30 天里 7 轮用过","tokens":"347","share":"0.2%","width":0.0165395614871306,"mark":null,"open":{"screen":"text","target":"run:tools-merged|5|p.18e412986b90b59cab561e08b1bd46ab"},"items":[]},{"name":"tool_search","note":"找工具，永远常驻","tokens":"642","share":"0.4%","width":0.030600571973307913,"mark":null,"open":{"screen":"text","target":"run:tools-merged|5|p.faf21e50613b4024ee73d2506da348f7"},"items":[]},{"name":"scheduled_task_create","note":"这一代加载 · 30 天里 0 轮用过","tokens":"1,829","share":"1.2%","width":0.08717826501429933,"mark":null,"open":{"screen":"text","target":"run:tools-merged|5|p.c3d270ce666fd28351320d197b3dbe53"},"items":[]},{"name":"可按需加载 4 个","note":"不占上下文","tokens":"7,434","share":"0%","width":0,"mark":null,"open":null,"items":[{"name":"rule_create","note":"30 天里 0 轮用过","tokens":"3,658","share":"0%","width":0,"mark":null,"open":null},{"name":"condition_task_create","note":"30 天里 0 轮用过","tokens":"1,705","share":"0%","width":0,"mark":null,"open":null},{"name":"grep","note":"30 天里 0 轮用过","tokens":"1,080","share":"0%","width":0,"mark":null,"open":null},{"name":"settings_change","note":"30 天里 0 轮用过","tokens":"991","share":"0%","width":0,"mark":null,"open":null}]}]},{"swatch":"system","name":"系统提示","count":"1 节","facts":[],"note":null,"tokens":"1 万","share":"6.8%","width":0.06831333333333334,"mark":"hit","items":[{"name":"你是谁","note":null,"tokens":"1 万","share":"6.8%","width":1,"mark":null,"open":{"screen":"text","target":"run:tools-merged|5|p.81df3f288aacabb48de846b48366ab95"},"items":[]}]},{"swatch":"history","name":"以前的对话","count":null,"facts":[],"note":null,"tokens":"2.1 万","share":"14%","width":0.13764,"mark":"partial","items":[{"name":"Himawari 回的话","note":null,"tokens":"1.4 万","share":"9.2%","width":0.6666666666666666,"mark":"hit","open":{"screen":"text","target":"run:tools-merged|5|h.assistant"},"items":[]},{"name":"以前各轮附的资料","note":null,"tokens":"3,976","share":"2.7%","width":0.1925796764506442,"mark":"partial","open":null,"items":[{"name":"运行环境说明","note":null,"tokens":"3,976","share":"2.7%","width":1,"mark":"partial","open":{"screen":"text","target":"run:tools-merged|5|h.material.runtime-environment"}}]},{"name":"你说的话","note":null,"tokens":"2,906","share":"1.9%","width":0.14075365688268915,"mark":"full","open":{"screen":"text","target":"run:tools-merged|5|h.owner"},"items":[]}]},{"swatch":"materials","name":"这一轮附上的资料","count":null,"facts":[],"note":null,"tokens":"31","share":"<0.1%","width":0.00020666666666666666,"mark":"full","items":[{"name":"时间","note":null,"tokens":"31","share":"<0.1%","width":1,"mark":null,"open":{"screen":"text","target":"run:tools-merged|5|p.ec0cca4d419bfe110b7f77b61a400ace"},"items":[]}]},{"swatch":"message","name":"这一轮说的话","count":null,"facts":[],"note":null,"tokens":"24","share":"<0.1%","width":0.00016,"mark":"full","items":[{"name":"你这一轮说的话","note":null,"tokens":"24","share":"<0.1%","width":1,"mark":null,"open":{"screen":"text","target":"run:tools-merged|5|p.2cb720c974e1989b44e9a9659029131d"},"items":[]}]},{"swatch":"steps","name":"这一轮里前几步","count":null,"facts":[],"note":null,"tokens":"72","share":"<0.1%","width":0.00048,"mark":"full","items":[{"name":"调用 tool_search","note":null,"tokens":"24","share":"<0.1%","width":0.3333333333333333,"mark":null,"open":{"screen":"text","target":"run:tools-merged|5|p.7289f3bcf959b2ed1be124cb351c519b"},"items":[]},{"name":"tool_search 的结果","note":null,"tokens":"47","share":"<0.1%","width":0.6527777777777778,"mark":null,"open":{"screen":"text","target":"run:tools-merged|5|p.21732ae90a62a395d769ca26afe75e72"},"items":[]}]}],"free":{"tokens":"9.8 万","share":"65%"},"lines":[{"key":"超过这个数，先清掉较早的工具结果","value":"10 万"},{"key":"到这个数，自动压缩成摘要","value":"15 万"},{"key":"这个对话上次压缩","value":"还没压缩过"}]},{"kind":"section","title":"模型回的"},{"kind":"text","label":null,"body":"明天晴，适合去。已经记到日历。","style":"mono","mark":null}]}}
    """#

    static let developerToolStep = #"""
    {"payload":{"screen":"step","target":"run:weather|4","title":"web_search","range":null,"blocks":[{"kind":"pairs","pairs":[{"key":"类型","value":"工具调用","valueTone":"ink"},{"key":"开始于","value":"第 3.0 秒","valueTone":"ink"},{"key":"用时","value":"1.5 秒","valueTone":"ink"},{"key":"结果","value":"成功","valueTone":"ink"},{"key":"另外等你批准","value":"1.0 秒","valueTone":"ink"}]},{"kind":"section","title":"输入"},{"kind":"text","label":null,"body":"{\"query\":\"鎌倉 天気 明日\"}","style":"mono"},{"kind":"section","title":"输出"},{"kind":"text","label":null,"body":"鎌倉 明日 晴れ 最高 14℃","style":"mono"}]}}
    """#

    static func developerText(_ target: String) -> String {
        #"{"payload":{"screen":"text","target":"\#(target)","title":"原文","range":null,"blocks":[{"kind":"text","label":null,"body":"明天晴，适合去。已经记到日历。","style":"mono"}]}}"#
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
        return #"{"payload":{"live":true,"ready":true,"status":"\#(overall)","dependencies":[{"name":"worker","required":true,"status":"healthy","reasonCode":null},{"name":"sqlite","required":true,"status":"healthy","reasonCode":null},{"name":"model-provider","required":false,"status":"healthy","reasonCode":null},{"name":"memory-embedding","required":false,"status":"healthy","reasonCode":null},\#(dependency)],"deployment":{"name":"2026-11-26-fiftyfirst","installedAt":"2026-11-26T07:40:00.000Z"},"host":{"cpuCores":4,"cpuUsedPercent":12.5,"loadAverage":1.22,"memoryTotalBytes":25769803776,"memoryAvailableBytes":14318063616,"uptimeSeconds":432000,"serviceStartedAt":"2026-11-26T07:41:03.000Z"},"disk":{"availableBytes":151514055393,"totalBytes":222157357056},"memoryBackground":\#(detail),"generatedAt":\#(at(0))}}"#
    }
    static let serverStatusModelDown = #"{"payload":{"live":true,"ready":true,"status":"degraded","dependencies":[{"name":"worker","required":true,"status":"healthy","reasonCode":null},{"name":"sqlite","required":true,"status":"healthy","reasonCode":null},{"name":"model-provider","required":false,"status":"unavailable","reasonCode":"MODEL_SERVICE_REFUSED_403","since":"2026-11-26T07:27:00.000Z","alertedAt":"2026-11-26T07:32:00.000Z"},{"name":"memory-embedding","required":false,"status":"healthy","reasonCode":null}],"deployment":{"name":"2026-11-26-fiftyfirst","installedAt":"2026-11-26T07:40:00.000Z"},"host":{"cpuCores":4,"cpuUsedPercent":12.5,"loadAverage":1.22,"memoryTotalBytes":25769803776,"memoryAvailableBytes":14318063616,"uptimeSeconds":432000,"serviceStartedAt":"2026-11-26T07:41:03.000Z"},"disk":{"availableBytes":151514055393,"totalBytes":222157357056},"generatedAt":"2026-11-26T08:00:00.000Z"}}"#

    private static let importPreview = #"{"payload":{"files":[{"name":"MEMORY.md","state":"read","found":4}],"found":4,"items":[{"contentRef":"demo-a","text":"每天早上跑步","from":"MEMORY.md · User Profile","category":"preference","subCategory":null,"flag":null,"selectable":true,"checked":true},{"contentRef":"demo-b","text":"对花生过敏","from":"MEMORY.md · User Profile","category":"health","subCategory":null,"flag":"duplicate","selectable":false,"checked":false},{"contentRef":"demo-c","text":"周五下午和田中开会","from":"MEMORY.md · User Profile","category":"event","subCategory":null,"flag":"similar","selectable":true,"checked":false},{"contentRef":"demo-d","text":"用 pnpm 而不是 npm","from":"MEMORY.md · General Tips","category":"project","subCategory":"Codex","flag":"coding","selectable":true,"checked":false}]}}"#

    private static var memories: String {
        let items = [
            memory("m9", "规矩", "给没发过邮件的人发信，先问我", inference: false, recordedAt: "2026-10-20T03:00:00Z", lastUsedAt: nil, quote: "第一次给谁发邮件都先让我看一眼"),
            memory("m8", "出行", "出差安排的习惯：去大阪、名古屋这类三小时以内的城市坐新干线，不坐飞机；车票订早上八点前后出发的那一班，座位要靠窗，带插座的车厢优先。酒店选离会场步行十分钟以内的商务酒店，不要胶囊旅馆，也不要需要和别人共用浴室的地方；一晚预算控制在一万五千日元以内，超过了先问他。如果会议在下午，前一天晚上不提前过去，当天早上出发就行；如果会议在上午十点前，就前一天晚上入住。如果同一周有两次出差，中间那天不要再排别的会，留给他整理材料和休息。回程尽量当天回来，除非最后一个会结束已经过了晚上八点。出差期间的晚饭不用安排，他自己解决，但要提前查好酒店附近有没有营业到很晚的拉面店。要是新干线因为天气停运，直接改订第二天最早的一班，再告诉他。所有车票和酒店确认邮件都转到他的工作邮箱，同时在日历上建一个包含车次、座位号和酒店地址的事件。每次出差回来的第二天上午提醒他报销，报销截止是每月二十五号，过了就要等下个月。", inference: false, recordedAt: "2026-11-11T03:00:00Z", lastUsedAt: "2026-11-14T00:30:00Z", quote: "出差都照这个来"),
            memory("m1", "出行", "从家走到车站约 18 分钟", inference: true, recordedAt: "2026-11-10T01:00:00Z", lastUsedAt: "2026-11-12T01:20:00Z", quote: nil),
            memory("m5", "出行", "坐新干线喜欢靠窗", inference: false, recordedAt: "2026-10-30T03:00:00Z", lastUsedAt: nil, quote: "以后都帮我订靠窗的", earlier: ("坐新干线喜欢靠过道", "2026-09-12T03:00:00Z")),
            memory("m2", "工作", "每周五下午和田中有例会", inference: false, recordedAt: "2026-11-03T03:00:00Z", lastUsedAt: "2026-11-07T00:00:00Z", quote: "以后每周五下午都和田中开会"),
            memory("m6", "工作", "第一次给外面的人发邮件先让我看，同事不用", inference: false, recordedAt: "2026-11-08T03:00:00Z", lastUsedAt: nil, quote: "同事就不用问我了"),
            memory("m3", "身体", "对花生过敏", inference: false, recordedAt: "2026-10-21T03:00:00Z", lastUsedAt: "2026-11-05T03:00:00Z", quote: "我花生过敏"),
            memory("m7", "工作", "周三早上去健身房", inference: true, recordedAt: "2026-10-02T03:00:00Z", lastUsedAt: nil, quote: nil, status: "trashed", updatedAt: "2026-11-24T03:00:00Z"),
        ]
        return #"{"payload":{"memories":[\#(items.joined(separator: ","))],"imports":[],"capturePaused":false}}"#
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

    private static let rules = #"""
    {"payload":{"rules":[
      {"ruleId":"r1","type":"quiet_hours","summary":"给没发过邮件的人发信，先问我","status":"active","enforced":true,"updatedAt":"2026-10-20T03:00:00Z","quote":"第一次给谁发邮件都先让我看一眼","changes":1,"lastUsed":{"at":"2026-11-12T01:02:00Z","kind":"email","decisionId":"decision-1"},"quoteSuperseded":true,"quoteLatestMemoryId":"m6","sourceMemoryId":"m9"},
      {"ruleId":"r2","type":"spend_limit","summary":"花钱超过 5000 日元先问我","status":"active","enforced":true,"updatedAt":"2026-10-28T03:00:00Z","quote":null,"changes":0,"lastUsed":null,"quoteSuperseded":false,"quoteLatestMemoryId":null,"sourceMemoryId":null}
    ],"allowances":[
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

private actor DemoTransport: DeviceTransport {
    let allowances: Bool
    let memoryCount: Int?
    let batches: Bool
    let developer: Bool
    let modelDown: Bool
    let skippedMessages: Bool
    let memoryBackground: ManageDemoMemoryBackground

    init(allowances: Bool, memoryCount: Int? = nil, batches: Bool = false, developer: Bool = true, modelDown: Bool = false, skippedMessages: Bool = true, memoryBackground: ManageDemoMemoryBackground = .normal) {
        self.allowances = allowances
        self.memoryCount = memoryCount
        self.batches = batches
        self.developer = developer
        self.modelDown = modelDown
        self.skippedMessages = skippedMessages
        self.memoryBackground = memoryBackground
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
        if type == "developer.screen.read", !developer {
            return DeviceResponse(status: 501, body: Data(#"{"error":{"code":"PORT_OPERATION_NOT_INSTALLED"}}"#.utf8))
        }
        if type == "server.status.read", modelDown {
            return DeviceResponse(status: 200, body: Data(ManageDemo.serverStatusModelDown.utf8))
        }
        if type == "server.status.read" {
            return DeviceResponse(status: 200, body: Data(ManageDemo.serverStatus(memoryBackground).utf8))
        }
        if type == "memory.overview.read", let memoryCount {
            return DeviceResponse(status: 200, body: Data(ManageDemo.manyMemories(memoryCount).utf8))
        }
        if type == "memory.overview.read", batches {
            return DeviceResponse(status: 200, body: Data(ManageDemo.memoriesWithBatches.utf8))
        }
        if type == "developer.screen.read", case .object(let payload)? = body["payload"] {
            let screen = payload["screen"].flatMap { if case .string(let name) = $0 { name } else { nil } } ?? "home"
            let target = payload["target"].flatMap { if case .string(let name) = $0 { name } else { nil } }
            return DeviceResponse(status: 200, body: Data(ManageDemo.developerScreen(screen, target: target, skippedMessages: skippedMessages).utf8))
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
        let lines = heldLines.enumerated().map { index, text in
            OwnerFileDiff.Line(change: .removed, oldNumber: index + 1, newNumber: nil, parts: [.init(text: text, changed: false)])
        }
        let held = HeldFileChange(approvalRequestId: heldApprovalId, change: .deleted, state: "pending", current: pvz, proposedSizeBytes: nil, expiresAt: now.addingTimeInterval(86_400), kind: .lines, added: 0, removed: heldLines.count, beforeLineCount: heldLines.count, afterLineCount: 0, hunks: [OwnerFileDiff.Hunk(oldStart: 1, oldLines: heldLines.count, newStart: 0, newLines: 0, lines: lines)])
        return OwnerFilesStore(files: [pvz], contents: [pvz.fileId: Data(heldLines.joined(separator: "\n").utf8)], held: [heldApprovalId: held])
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
