#if DEBUG
import Foundation
import HimawariCore
import HimawariDesign
import SwiftUI

public enum ManageDemoScreen: String, CaseIterable, Sendable {
    case memory = "05-memory"
    case memoryDetail = "06-memory-detail"
    case memoryEdit = "18-memory-more-1-edit"
    case rules = "18-memory-more-2-rules"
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
    case herAllowanceDays = "next-3-her-allowance-days"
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
    case herDeveloper = "next-14-her-developer"
    case herNoDeveloper = "next-14-her-no-developer"
    case herWorkSettings = "next-12-her-work-settings"
    case herWorkSetting = "next-12-her-work-setting"
    case herAppearance = "next-14-her-appearance"
    case herBubbleColor = "next-14-her-bubble-color"
    case herFiles = "next-15-her-files"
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
            NavigationStack { MemoryRootView(store: ManageDemo.memoryStore(), opening: .memory("m1")) }
        case .memoryEdit:
            NavigationStack { MemoryRootView(store: ManageDemo.memoryStore(), opening: .edit("m5")) }
        case .rules:
            NavigationStack { RulesPage(store: ManageDemo.memoryStore(), quietHours: nil) }
        case .ruleDetail:
            NavigationStack { RulesPage(store: ManageDemo.memoryStore(), quietHours: nil, opening: "r1") }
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
            NavigationStack { MemoryRootView(store: ManageDemo.memoryStore(batches: true), opening: .batch("cascade:demo")) }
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
        case .herDeveloper:
            her([.developer])
        case .herNoDeveloper:
            her([], developer: false)
        case .herWorkSettings:
            her([.developer, .workSettings])
        case .herAppearance:
            her([.personalization, .appearance], personal: true)
        case .herBubbleColor:
            her([.personalization, .bubbleColor], personal: true)
        case .herWorkSetting:
            her([.developer, .workSettings, .workSetting("subthreadLayers")])
        case .herFiles:
            her([.files], files: ManageDemo.latestFiles())
        case .herAllowanceDays:
            AllowanceDaysSheet(days: 7) { _ in }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .himawariScreenBackground()
        }
    }

    private func her(_ path: [HerPage.Page], allowances: Bool = true, timers: TimersStore = .demo(), memoryImport: MemoryImportStore? = nil, personal: Bool = false, developer: Bool = true, files: [OwnerFile] = []) -> some View {
        HerPage(
            settings: ManageDemo.settingsStore(),
            memory: ManageDemo.memoryStore(allowances: allowances),
            quietHours: QuietHoursStore(gateway: ManageDemo.gateway()),
            timers: timers,
            personal: personal ? ManageDemo.personalStore() : nil,
            files: OwnerFilesStore(files: files),
            gateway: ManageDemo.gateway(developer: developer),
            memoryImport: memoryImport,
            listening: DemoListening(),
            actions: .demo(),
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
        let tiers: [ChatModel.PriceTier] = [.low, .mid, .high]
        let options = (0..<count).map { index in
            ChatModel(
                ref: "bench-\(index)", name: "Bench Model \(index) Flash", provider: "magpie", thinkingLevels: ["off", "high"],
                price: .init(input: 0.15, output: 0.6), priceTier: tiers[index % tiers.count]
            )
        }
        let store = PersonalStore(
            gateway: ManageDemo.gateway(),
            preferences: OwnerPreferences(name: "Andy", modelRef: "bench-0", thinkingLevel: "high", revision: 1),
            models: ChatModels(defaultRef: "bench-0", options: options)
        )
        return NavigationStack { ModelPage(store: store) {} }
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
            file("f-beihai-6", "beihai_pdf_v2.py", .code, "text/x-python", version: 6, minutesAgo: 40),
            file("f-notes-1", "notes.txt", .document, "text/plain", version: 1, minutesAgo: 90),
        ]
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

    static func gateway(allowances: Bool = true, memoryCount: Int? = nil, batches: Bool = false, developer: Bool = true) -> ManageGateway {
        ManageGateway(transport: DemoTransport(allowances: allowances, memoryCount: memoryCount, batches: batches, developer: developer), makeIdentifier: { UUID().uuidString })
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
        case "server.status.read": serverStatus
        case "developer.overview.read": developerOverview
        case "think.settings.read": workSettings
        case "memory.import.preview.read": importPreview
        case "quiet_hours.read": #"{"payload":{"version":"v1","editable":true,"enabled":true,"start":"23:00","end":"07:00","classes":["scheduled_reminder","run_result","mail_reminder","her_words"],"rules":[{"ruleId":"rule-quiet","summary":"晚上 11 点到早上 7 点别推"}]}}"#
        default: "{}"
        }
    }

    static let workSettings = #"""
    {"payload":{"revision":2,"enabled":true,"generatedAt":"2026-12-03T03:00:00Z","items":[
      {"key":"runTimeoutMinutes","value":10,"defaultValue":10,"minimum":1,"maximum":120,"unit":"minutes","kind":"duration","storageUnit":"min","overridden":false,
       "label":{"zh-CN":"一次最长时间","en":"Time limit per run","ja":"1 回の最大時間"},
       "description":{"zh-CN":"一次运行超过这么多分钟还没结束，就停下，这批事回到收件箱重试。","en":"A run still going after this many minutes is stopped and its events go back to the inbox to be tried again.","ja":"1 回の実行がこの時間を過ぎても終わらなければ止め、その件は受信箱に戻して試し直します。"},
       "unitLabel":{"zh-CN":"分钟","en":"minutes","ja":"分"}},
      {"key":"subthreadLayers","value":3,"defaultValue":3,"minimum":2,"maximum":10,"unit":"layers","kind":"count","storageUnit":"count","overridden":false,
       "label":{"zh-CN":"任务最多几层","en":"Task layers","ja":"タスクの最大階層"},
       "description":{"zh-CN":"主对话算第 1 层，后台子线程还能再开子线程，最多到这么多层。到了最后一层的子线程不再开子线程；改了只影响以后新开的子线程。","en":"The main conversation counts as layer 1, and background subthreads may open subthreads of their own, down to this many layers. A subthread on the last layer cannot open more. A change affects only subthreads opened afterwards.","ja":"メイン会話を第 1 階層と数え、バックグラウンドのサブスレッドがさらにサブスレッドを開けるのはこの階層までです。最後の階層のサブスレッドはこれ以上開けません。変更はこれから開くサブスレッドにだけ効きます。"},
       "unitLabel":{"zh-CN":"层","en":"layers","ja":"階層"}},
      {"key":"subthreadTreeBudgetDollars","value":2,"defaultValue":1,"minimum":1,"maximum":100,"unit":"dollars","kind":"count","storageUnit":"count","overridden":true,
       "label":{"zh-CN":"一件后台任务最多花多少钱","en":"Budget per background task","ja":"バックグラウンドタスク 1 件の予算"},
       "description":{"zh-CN":"主对话开一个子线程去办一件事时，这个子线程和它下面开的全部子线程合起来最多花这么多，花到就整件事停下，等你决定加钱还是不做了。改了只影响以后新开的任务。","en":"When the main conversation opens a subthread for a task, that subthread and every subthread below it may spend this much in total. Once reached, the whole task pauses until you decide to add money or drop it. A change affects only tasks opened afterwards.","ja":"メイン会話がサブスレッドを開いて 1 件のタスクを任せるとき、そのサブスレッドと配下のサブスレッドを合わせてこの金額まで使えます。達するとタスク全体が止まり、予算を足すかやめるかをあなたが決めます。変更はこれから開くタスクにだけ効きます。"},
       "unitLabel":{"zh-CN":"美元","en":"US dollars","ja":"米ドル"}}
    ]}}
    """#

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

    static let developerOverview = #"""
    {"payload":{"periodDays":7,"periodChoices":[1,7,30],"since":"2026-11-29T15:00:00.000Z","until":"2026-12-06T15:00:00.000Z","timeZone":"Asia/Tokyo","ownerCount":1,"activeOwnerCount":1,"previousActiveOwnerCount":1,
     "tasks":{"total":{"finished":42,"completed":39,"failed":2,"cancelled":1,"open":1},"previousTotal":{"finished":35,"completed":31,"failed":4,"cancelled":0,"open":0},"successRate":0.951,"previousSuccessRate":0.886,
      "bySource":[{"source":"user_message","finished":36,"completed":34,"failed":1,"cancelled":1,"open":1},{"source":"schedule","finished":6,"completed":5,"failed":1,"cancelled":0,"open":0}],
      "daily":[{"date":"2026-11-30","finished":5,"completed":5,"failed":0,"cancelled":0,"open":0},{"date":"2026-12-01","finished":7,"completed":6,"failed":1,"cancelled":0,"open":0},{"date":"2026-12-02","finished":4,"completed":4,"failed":0,"cancelled":0,"open":0},{"date":"2026-12-03","finished":8,"completed":7,"failed":0,"cancelled":1,"open":0},{"date":"2026-12-04","finished":6,"completed":6,"failed":0,"cancelled":0,"open":0},{"date":"2026-12-05","finished":9,"completed":8,"failed":1,"cancelled":0,"open":0},{"date":"2026-12-06","finished":3,"completed":3,"failed":0,"cancelled":0,"open":1}],
      "completedDurationMs":{"count":39,"median":8400,"p95":61000},"truncated":false,"stuck":0},
     "approvals":{"byStatus":[{"status":"approved","count":5},{"status":"denied","count":1}],"approvalRate":0.833,"medianResponseMs":42000},
     "models":[{"provider":"magpie","model":"group/himawari-main","calls":318,"inputTokens":4120000,"outputTokens":96000,"cacheReadTokens":3380000,"cacheHitRate":0.82,"estimatedCostUsd":0.4123,"byPurpose":[{"purpose":"chat","calls":260},{"purpose":"memory-capture","calls":58}]}],
     "actions":{"byTool":[{"tool":"gmail.send","total":3,"byState":[{"state":"done","count":3}]}],"byUndo":[{"undo":"program","count":3}]},
     "proposals":{"byOutcome":[],"byRating":[]},
     "conditionTasks":{"byStatus":[{"status":"waiting","count":2}],"byCreator":[{"createdBy":"owner","count":2}],"metCount":1},
     "speed":{"firstText":{"count":36,"median":2100,"p95":9800},"previousFirstText":{"count":30,"median":2600,"p95":12000}},
     "tools":[{"tool":"web_search","calls":48,"failed":2,"notDispatched":0,"unresolved":0,"duration":{"count":48,"median":1300,"p95":4200}},{"tool":"gmail_send","calls":3,"failed":0,"notDispatched":1,"unresolved":0,"duration":{"count":2,"median":900,"p95":1100}}],
     "quality":{"costPerCompletedTaskUsd":0.0063,"previousCostPerCompletedTaskUsd":0.0071,"toolCallsPerTask":{"count":38,"median":1,"p95":6},"ownerStops":{"finished":38,"stopped":2,"rate":0.0526},"memoryUndo":{"batches":7,"undone":1,"rate":0.1429}},
     "cache":{"floor":0.85,"drop":0.05,"hitRate":0.77,"previousHitRate":0.83,"unreportedCalls":3,"daily":[{"date":"2026-11-30","provider":"magpie","model":"himawari-main","calls":40,"inputTokens":200000,"cacheReadTokens":164000,"hitRate":0.82},{"date":"2026-12-01","provider":"magpie","model":"himawari-main","calls":40,"inputTokens":200000,"cacheReadTokens":168000,"hitRate":0.84},{"date":"2026-12-02","provider":"magpie","model":"himawari-main","calls":40,"inputTokens":200000,"cacheReadTokens":166000,"hitRate":0.83},{"date":"2026-12-03","provider":"magpie","model":"himawari-main","calls":40,"inputTokens":200000,"cacheReadTokens":122000,"hitRate":0.61},{"date":"2026-12-04","provider":"magpie","model":"himawari-main","calls":40,"inputTokens":200000,"cacheReadTokens":115999,"hitRate":0.58},{"date":"2026-12-05","provider":"magpie","model":"himawari-main","calls":40,"inputTokens":200000,"cacheReadTokens":172000,"hitRate":0.86},{"date":"2026-12-06","provider":"magpie","model":"himawari-main","calls":40,"inputTokens":200000,"cacheReadTokens":176000,"hitRate":0.88}],"releases":[{"release":"2026-11-29-a1b2c3d4","startedAt":"2026-11-29T02:00:00.000Z","date":"2026-11-29"},{"release":"2026-12-03-e5f6a7b8","startedAt":"2026-12-03T01:00:00.000Z","date":"2026-12-03"},{"release":"2026-12-05-c9d0e1f2","startedAt":"2026-12-05T00:30:00.000Z","date":"2026-12-05"}],"byRelease":[{"release":"2026-12-05-c9d0e1f2","calls":80,"inputTokens":400000,"cacheReadTokens":348000,"hitRate":0.87,"dropped":false,"misses":[{"cause":"expired_or_short","count":6,"missedTokens":41000}]},{"release":"2026-12-03-e5f6a7b8","calls":80,"inputTokens":400000,"cacheReadTokens":238000,"hitRate":0.595,"dropped":true,"misses":[{"cause":"tools_changed","count":31,"missedTokens":152000},{"cause":"expired_or_short","count":4,"missedTokens":20000}]},{"release":"2026-11-29-a1b2c3d4","calls":120,"inputTokens":600000,"cacheReadTokens":498000,"hitRate":0.83,"dropped":false,"misses":[{"cause":"compacted","count":2,"missedTokens":60000},{"cause":"expired_or_short","count":5,"missedTokens":30000}]}],"misses":[{"cause":"tools_changed","count":31,"missedTokens":152000},{"cause":"expired_or_short","count":15,"missedTokens":91000},{"cause":"compacted","count":2,"missedTokens":60000}]},
     "memory":{"active":214,"changes":[{"kind":"created","count":12},{"kind":"edited","count":2},{"kind":"updated","count":5}],"retired":2,"batches":[{"kind":"dream","status":"completed","undone":false,"count":7,"created":12,"updated":5,"trashed":2}]}}}
    """#

    private static let serverStatus = #"{"payload":{"live":true,"ready":true,"status":"healthy","dependencies":[{"name":"worker","required":true,"status":"healthy","reasonCode":null},{"name":"sqlite","required":true,"status":"healthy","reasonCode":null},{"name":"model-provider","required":false,"status":"healthy","reasonCode":null},{"name":"memory-embedding","required":false,"status":"healthy","reasonCode":null}],"deployment":{"name":"2026-11-26-fiftyfirst","installedAt":"2026-11-26T07:40:00.000Z"},"host":{"cpuCores":4,"cpuUsedPercent":12.5,"loadAverage":1.22,"memoryTotalBytes":25769803776,"memoryAvailableBytes":14318063616,"uptimeSeconds":432000,"serviceStartedAt":"2026-11-26T07:41:03.000Z"},"disk":{"availableBytes":151514055393,"totalBytes":222157357056},"generatedAt":"2026-11-26T08:00:00.000Z"}}"#

    private static let importPreview = #"{"payload":{"files":[{"name":"MEMORY.md","state":"read","found":4}],"found":4,"items":[{"contentRef":"demo-a","text":"每天早上跑步","from":"MEMORY.md · User Profile","category":"preference","subCategory":null,"topic":null,"flag":null,"selectable":true,"checked":true},{"contentRef":"demo-b","text":"对花生过敏","from":"MEMORY.md · User Profile","category":"health","subCategory":null,"topic":"health","flag":"duplicate","selectable":false,"checked":false},{"contentRef":"demo-c","text":"周五下午和田中开会","from":"MEMORY.md · User Profile","category":"event","subCategory":null,"topic":null,"flag":"similar","selectable":true,"checked":false},{"contentRef":"demo-d","text":"用 pnpm 而不是 npm","from":"MEMORY.md · General Tips","category":"project","subCategory":"Codex","topic":null,"flag":"coding","selectable":true,"checked":false}]}}"#

    private static var memories: String {
        let items = [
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
          {"batchId":"cascade:demo","kind":"cascade","finishedAt":"\#(hoursAgo(2))","undone":false,"items":[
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
      {"ruleId":"r1","type":"quiet_hours","summary":"给没发过邮件的人发信，先问我","status":"active","enforced":true,"updatedAt":"2026-10-20T03:00:00Z","quote":"第一次给谁发邮件都先让我看一眼","changes":1,"lastUsed":{"at":"2026-11-12T01:02:00Z","kind":"email","decisionId":"decision-1"},"quoteSuperseded":true,"quoteLatestMemoryId":"m6"},
      {"ruleId":"r2","type":"spend_limit","summary":"花钱超过 5000 日元先问我","status":"active","enforced":true,"updatedAt":"2026-10-28T03:00:00Z","quote":null,"changes":0,"lastUsed":null,"quoteSuperseded":false,"quoteLatestMemoryId":null}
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

    init(allowances: Bool, memoryCount: Int? = nil, batches: Bool = false, developer: Bool = true) {
        self.allowances = allowances
        self.memoryCount = memoryCount
        self.batches = batches
        self.developer = developer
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
        if type == "developer.overview.read", !developer {
            return DeviceResponse(status: 501, body: Data(#"{"error":{"code":"PORT_OPERATION_NOT_INSTALLED"}}"#.utf8))
        }
        if type == "memory.overview.read", let memoryCount {
            return DeviceResponse(status: 200, body: Data(ManageDemo.manyMemories(memoryCount).utf8))
        }
        if type == "memory.overview.read", batches {
            return DeviceResponse(status: 200, body: Data(ManageDemo.memoriesWithBatches.utf8))
        }
        return DeviceResponse(status: 200, body: Data(ManageDemo.answer(type, allowances: allowances).utf8))
    }
}
#endif
