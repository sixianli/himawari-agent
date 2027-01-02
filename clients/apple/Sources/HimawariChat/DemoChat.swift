#if DEBUG
import Foundation
import HimawariCore
import HimawariDesign

public struct DemoChatState {
    public var threads: [ThreadSummary] = []
    public var texts: [String: String] = [:]
    public var details: [String: ThreadDetail] = [:]
    public var queued: [OutboxItem] = []
    public var streaming: [String: [StreamingReply]] = [:]
    public var connection: ChatConnection = .online
    public var executions: [String: [ExecutionRecord]] = [:]
    public var backgroundWork: BackgroundWork?
    public var written: [String: WrittenText] = [:]
    public var held: [String: [DoneAction]] = [:]
    public var roundSummaries: [String: RoundSummary] = [:]
    public var taskTrees: [String: TaskTree] = [:]
    public var photos: [String: IconName] = [:]
    public var keptSentFiles: [(original: String, name: String, text: String)] = []
    public var photoUpload: DemoPhotoUpload?
    public var onlineComputers: [String: OnlineComputer] = [:]

    public init() {}
}

public struct DemoPhotoUpload {
    let text: String
    let threadId: String
    let received: Int
    let total: Int
    let paused: Bool
}

actor DemoHeldActions: HeldActionsSource {
    private var entries: [String: [DoneAction]]

    init(_ entries: [String: [DoneAction]]) {
        self.entries = entries
    }

    func held(threadId: String) async throws -> [DoneAction] {
        entries[threadId] ?? []
    }

    func withdraw(_ entryIds: [String]) async throws {
        entries = entries.mapValues { list in list.filter { !entryIds.contains($0.entryId) } }
    }
}

extension ChatStore {
    public func demoStop(_ runId: String) {
        details.update { detail in
            ThreadDetail(thread: detail.thread, messages: detail.messages, runs: detail.runs.map { run in
                guard run.runId == runId else { return run }
                return DemoChatFixtures.DemoRun(runId: runId, question: run.progress?.forMessageId, status: "cancelled", line: .stopped).summary(revision: run.revision + 1)
            }, nextSequence: detail.nextSequence)
        }
        backgroundWork = backgroundWork.map { work in BackgroundWork(matters: work.matters, rounds: work.rounds.filter { $0.runId != runId }) }
    }

    public func demoTryAgain(_ runId: String) {
        details.update { detail in
            ThreadDetail(thread: detail.thread, messages: detail.messages, runs: detail.runs.map { run in
                guard run.runId == runId else { return run }
                return DemoChatFixtures.DemoRun.working("\(runId):again", for: run.progress?.forMessageId, .preparing, since: Date()).summary()
            }, nextSequence: detail.nextSequence)
        }
    }

    public func demoPlaceWords(_ messageId: String, changing jobRunId: String?) {
        details.update { detail in
            ThreadDetail(thread: detail.thread, messages: detail.messages, runs: detail.runs.map { run in
                guard let progress = run.progress, progress.messageId == messageId, let receipt = progress.receipt else { return run }
                var moved = jobRunId == nil
                    ? DemoChatFixtures.DemoRun.working("\(run.runId):own", for: messageId, .thinking, since: Date())
                    : DemoChatFixtures.DemoRun(runId: run.runId, question: messageId, status: "cancelled", line: .done)
                moved.receipt = RoundProgress.Receipt(
                    kind: jobRunId == nil ? .separate : .joined,
                    jobRunId: jobRunId ?? receipt.jobRunId,
                    jobMessageId: receipt.jobMessageId,
                    heardAt: jobRunId == nil ? nil : DemoChatFixtures.now
                )
                return moved.summary(revision: run.revision + 1)
            }, nextSequence: detail.nextSequence)
        }
    }

    public func demoStopBackground(_ threadId: String, matter: String?) {
        guard let work = backgroundWork else { return }
        let matters = work.matters.map { item in
            var stopping: Set<String> = matter == item.matter ? Set(item.subthreads.map(\.subthreadId)) : [threadId]
            for subthread in item.subthreads where subthread.parentSubthreadId.map(stopping.contains) == true {
                stopping.insert(subthread.subthreadId)
            }
            return BackgroundWork.Matter(matter: item.matter, subthreads: item.subthreads.map { subthread in
                guard stopping.contains(subthread.subthreadId), subthread.status == .open else { return subthread }
                return subthread.stopped()
            })
        }
        backgroundWork = BackgroundWork(matters: matters, rounds: work.rounds)
    }

    public func demoRead(_ state: DemoChatState) async {
        for (threadId, detail) in state.details {
            await take(detail, in: threadId, acceptedBefore: []) { refs in
                for ref in refs { texts[ref] = state.texts[ref] }
            }
        }
    }

    public static func demo(_ state: DemoChatState, keptIn local: LocalStore = MemoryLocalStore()) -> ChatStore {
        let store = ChatStore(
            api: DeviceAPI(http: DeviceHTTPClient()),
            store: local,
            heartbeatSeconds: { .infinity },
            onSessionInvalid: {}
        )
        store.frozen = true
        store.threads = state.threads
        store.texts.replace(with: state.texts)
        store.details.replace(with: state.details)
        store.queued = state.queued
        store.streaming.replace(with: state.streaming)
        store.connection = state.connection
        store.offlineShown = state.connection != .online
        store.executions.replace(with: state.executions)
        store.backgroundWork = state.backgroundWork
        store.written = state.written
        store.held.replace(with: state.held)
        store.roundSummaries = state.roundSummaries
        store.taskTrees = state.taskTrees
        if let upload = state.photoUpload { store.demoShow(upload) }
        store.onlineComputers = state.onlineComputers
        if !state.held.isEmpty { store.heldActions = DemoHeldActions(state.held) }
        for (ref, icon) in state.photos {
            if let picture = DemoPhoto.data(icon) { store.attachmentImages.keep(picture, for: ref) }
        }
        for file in state.keptSentFiles {
            _ = try? LocalFileName.write(Data(file.text.utf8), fileId: file.original, name: file.name, mediaType: "")
        }
        return store
    }
}

public enum DemoChatFixtures {
    public static let osakaThreadId = "thread-device-0000000000000000000000000000000a"

    public static let now: Date = {
        var components = DateComponents()
        components.year = 2026
        components.month = 11
        components.day = 12
        components.hour = 15
        return Calendar.current.date(from: components) ?? Date()
    }()

    private static func decode<T: Decodable>(_ object: Any) -> T {
        let data = try! JSONSerialization.data(withJSONObject: object)
        return try! JSONDecoder().decode(T.self, from: data)
    }

    private static func iso(_ date: Date) -> String {
        date.formatted(Date.ISO8601FormatStyle())
    }

    private static func thread(_ id: String, title: String, updated: Date, revision: Int = 3, removal: Int = 0) -> [String: Any] {
        [
            "threadId": id, "revision": revision, "removalRevision": removal, "status": "active", "titleRef": "title:\(id)",
            "answerLocale": "zh-CN", "messageWatermark": revision, "createdAt": iso(updated), "updatedAt": iso(updated),
        ]
    }

    static func message(_ id: String, _ sequence: Int, role: String, runId: String? = nil, at date: Date, options: [String: Any]? = nil, chosenFrom: [String: String]? = nil) -> [String: Any] {
        var object: [String: Any] = [
            "messageId": id, "sequence": sequence, "role": role, "contentRef": "text:\(id)",
            "status": "committed", "committedAt": iso(date),
        ]
        if let runId { object["runId"] = runId }
        if let options { object["options"] = options }
        if let chosenFrom { object["chosenFrom"] = chosenFrom }
        return object
    }

    private static func options(_ setId: String, state: String, _ items: [(id: String, label: String, action: String?)]) -> [String: Any] {
        [
            "setId": setId,
            "items": items.map { item -> [String: Any] in
                [
                    "optionId": item.id, "label": item.label, "reason": NSNull(), "state": state,
                    "action": item.action.map { ["tool": "mail.reply", "summary": $0] as [String: Any] } ?? NSNull(),
                ]
            },
        ]
    }

    struct DemoRun {
        let runId: String
        let question: String?
        let status: String
        let line: ProcessLine
        var inBackground = false
        var receivedAt = DemoChatFixtures.todayAt(14, 22)
        var receipt: RoundProgress.Receipt?
        var answer: RoundProgress.Answer?

        static func done(_ runId: String, for question: String?) -> DemoRun {
            DemoRun(runId: runId, question: question, status: "completed", line: .done)
        }

        static func failed(_ runId: String, for question: String?, reasonCode: String, status: String = "failed") -> DemoRun {
            DemoRun(runId: runId, question: question, status: status, line: .failed(RunFailure(reasonCode: reasonCode, triedAgain: false)))
        }

        static func waiting(_ runId: String, for question: String?, status: String = "awaiting_approval") -> DemoRun {
            DemoRun(runId: runId, question: question, status: status, line: .waiting)
        }

        static func queued(_ runId: String, for question: String?) -> DemoRun {
            DemoRun(runId: runId, question: question, status: "accepted", line: .queued)
        }

        static func working(_ runId: String, for question: String?, _ activity: ProcessLine.Doing.Activity, about: String? = nil, icon: String = "", since: Date) -> DemoRun {
            DemoRun(runId: runId, question: question, status: "running", line: .working(.init(activity: activity, text: about, icon: icon, startedAt: since)))
        }

        static func step(_ runId: String, for question: String?, _ text: String, icon: String, since: Date, again: Bool = false) -> DemoRun {
            DemoRun(runId: runId, question: question, status: "running", line: .working(.init(activity: .step, text: text, icon: icon, startedAt: since, again: again)))
        }

        var aside: DemoRun {
            var copy = self
            copy.inBackground = true
            return copy
        }

        func received(at time: Date) -> DemoRun {
            var copy = self
            copy.receivedAt = time
            return copy
        }

        func summary(revision: Int = 1) -> ThreadRunSummary {
            ThreadRunSummary(
                runId: runId,
                revision: revision,
                status: status,
                progress: RoundProgress(messageId: question, forMessageId: question, receivedAt: receivedAt, startedAt: line == .queued ? nil : receivedAt, inBackground: inBackground, tookStep: true, line: line, receipt: receipt, answer: answer)
            )
        }
    }

    private static func detail(_ thread: [String: Any], messages: [[String: Any]], runs: [DemoRun]) -> ThreadDetail {
        ThreadDetail(thread: decode(thread), messages: decode(messages), runs: runs.map { $0.summary() }, nextSequence: nil)
    }

    static let question = "周五去大阪见田中，帮我看下几点出门合适"
    static let answer = "会面定在 14:00，新大阪站附近。坐 9:30 的新干线，12:03 到，留出吃午饭的时间。你平时从家走到车站约 18 分钟，建议 8:50 出门。"
    static let answerOffline = "会面定在 14:00，新大阪站附近。坐 9:30 的新干线，12:03 到，留出吃午饭的时间。"
    static let answerStreaming = "会面定在 14:00，新大阪站附近。坐 9:30 的新干线"
    static let answerFormatted = """
    三班里 **9:30 那班最合适**：

    - 7:00：太早，到了要等 4 个小时
    - **9:30**：12:03 到，能吃午饭
    - 11:00：13:33 到，太赶

    | 出发 | 到达 | 指定席 |
    | --- | --- | --- |
    | 9:30 | 12:03 | 还有 |
    | 11:00 | 13:33 | 只剩靠过道 |
    """
    static let phraseQuestion = "讲解句子：ぶっちゃけ日本人の自分もXやるまでこんなヤバい連中の国だと思ってなかった"
    static let phraseAnswer = """
    词和语法拆开看：

    | 部分 | 意思 |
    | --- | --- |
    | **ぶっちゃけ** | 口语，等于“坦白说”“说真的”。 |
    | **日本人の自分も** | “身为日本人的我自己也”。 |
    | **Xやるまで** | “直到玩 X 之前”。 |
    | **こんなヤバい連中の国** | “这种危险/离谱家伙的国家”。 |
    | **だと思ってなかった** | “（之前）没想过是……”。 |

    所以整句的主张是：“我以前没意识到日本是这种地方，用了 X 才发现。”

    ```
    lsof -nP -iTCP:8080 -sTCP:LISTEN | awk '{print $1, $2, $9}' | sort | uniq
    ```
    """
    static let laptopQuestion = "帮我比一下这三台笔记本"
    static let laptopAnswer = """
    按你要写代码、常带出门来比：

    | 型号 | 屏幕 | 内存 | 重量 | 续航 | 适合谁 |
    | --- | --- | --- | --- | --- | --- |
    | 轻薄款 A | 13.6 英寸，亮度够在窗边用 | 16 GB，买后不能加 | 1.24 kg | 看视频约 15 小时 | 每天背着走，主要写代码、开会的人 |
    | 性能款 B | 14.2 英寸，刷新率高，滚动更顺 | 24 GB，可选到 48 GB | 1.55 kg | 看视频约 22 小时 | 要跑本地模型或剪视频的人 |
    | 大屏款 C | 16 英寸，两个窗口并排不挤 | 32 GB，有空插槽可以再加 | 2.1 kg | 办公约 9 小时 | 基本放在桌上，偶尔带走的人 |

    常带出门选第一台。
    """
    static let richQuestion = "写个 Swift 函数算两站之间的车程，顺便给我官网链接"
    static let richAnswer = """
    可以用 `TimeInterval` 算差值，[JR 东海官网](https://jr-central.co.jp) 有时刻表，也可以直接看 https://www.jr-central.co.jp/timetable 。

    ```swift
    func ride(from start: Date, to end: Date) -> Int {
        let minutes = end.timeIntervalSince(start) / 60
        return Int(minutes.rounded())
    }
    ```

    没写语言的代码块不上色：

    ```
    9:30 -> 12:03
    ```

    | 出发 | 到达 | 车程 |
    | --- | --- | --- |
    | 9:30 | 12:03 | 153 分钟 |

    另外 5*3 是 15，a.b 只是字段名。
    """
    static let answerFormattedStreaming = "三班里 **9:30 那班最合适**：\n\n- 7:00：太早，到了要等 4 个小时\n- **9:30**：12:0"

    static func todayAt(_ hour: Int, _ minute: Int, daysAgo: Int = 0) -> Date {
        let calendar = Calendar.current
        let day = calendar.date(byAdding: .day, value: -daysAgo, to: now) ?? now
        return calendar.date(bySettingHour: hour, minute: minute, second: 0, of: day) ?? day
    }

    private static func steps(runId: String, start: Date) -> [ExecutionRecord] {
        let items: [(String, String, String)] = [
            ("calendar", "看了日历", "calendar"),
            ("route", "查了路线", "train"),
            ("weather", "看了天气", "cloud"),
            ("memory", "用了 1 条记忆", "affiliate"),
        ]
        var records: [ExecutionRecord] = []
        for (index, item) in items.enumerated() {
            records.append(ExecutionRecord(id: "\(runId)-\(index)-a", sequence: index * 2 + 1, itemId: item.0, kind: .tool, phase: .started, name: item.0, occurredAt: start.addingTimeInterval(Double(index * 3)), activity: item.1, activityIcon: item.2))
            records.append(ExecutionRecord(id: "\(runId)-\(index)-b", sequence: index * 2 + 2, itemId: item.0, kind: .tool, phase: .completed, name: item.0, occurredAt: start.addingTimeInterval(Double(index * 3 + 3)), activity: "", activityIcon: ""))
        }
        return records
    }

    static func osaka(messages: [[String: Any]], runs: [DemoRun], texts: [String: String]) -> DemoChatState {
        var state = DemoChatState()
        let base = thread(osakaThreadId, title: "周五去大阪", updated: todayAt(14, 50))
        state.threads = [decode(base)]
        state.details[osakaThreadId] = detail(base, messages: messages, runs: runs)
        state.texts = texts.merging(["title:\(osakaThreadId)": "周五去大阪"]) { $1 }
        return state
    }

    public static func answered(stoppedReading: Bool = false) -> DemoChatState {
        let start = todayAt(14, 48)
        var state = osaka(
            messages: [
                message("m1", 1, role: "owner", at: start),
                message("m2", 2, role: "agent", runId: "run:0a", at: start.addingTimeInterval(13))
                    .merging(stoppedReading ? ["call": ["callId": "call-1", "cut": true, "lastWordsRef": "call-stopped:1"] as [String: Any]] : [:]) { $1 },
            ],
            runs: [.done("run:0a", for: "m1")],
            texts: ["text:m1": question, "text:m2": answer]
        )
        state.executions["run:0a"] = steps(runId: "run:0a", start: start)
        return state
    }

    public static func modelSubstituted() -> DemoChatState {
        var state = answered()
        let start = todayAt(14, 48)
        let note = #"{"chosenModelRef":"opencode-go/deepseek-v4-pro","chosenModelName":"DeepSeek V4 Pro","modelRef":"magpie-main","modelName":"himawari-main","provider":"opencode-go","reason":"refused","httpStatus":403}"#
        state.executions["run:0a", default: []].append(
            ExecutionRecord(id: "run:0a-substituted", sequence: 0, itemId: "run:0a-substituted", kind: .status, phase: .updated, name: ModelSubstitution.recordName, text: note, occurredAt: start)
        )
        return state
    }

    public static func modelRefused() -> DemoChatState {
        refusedTurn(code: "PI_MODEL_REFUSED", refusal: #"{"provider":"opencode-go","reason":"refused","httpStatus":403,"detail":"The OpenCode Go subscription for this API key's workspace has ended. An owner or admin can get it back at https://opencode.ai/console.","defaultAlsoRefused":false}"#)
    }

    public static func modelQuotaUsedUp() -> DemoChatState {
        refusedTurn(
            code: "PI_MODEL_QUOTA_EXCEEDED",
            refusal: #"{"provider":"claude-2","reason":"quota_exceeded","httpStatus":400,"detail":"Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.","defaultAlsoRefused":true}"#
        )
    }

    private static func refusedTurn(code: String, refusal: String) -> DemoChatState {
        let start = todayAt(14, 48)
        var state = failedBeforeStarting(reasonCode: code)
        state.executions["run:0a"] = [
            ExecutionRecord(id: "run:0a-refused", sequence: 1, itemId: "run:0a-refused", kind: .status, phase: .failed, name: RunFailure.recordName, text: code, occurredAt: start, output: refusal),
        ]
        return state
    }

    public static func resultUnconfirmed() -> DemoChatState {
        let start = todayAt(14, 48)
        var state = osaka(
            messages: [message("m1", 1, role: "owner", runId: "run:0a", at: start)],
            runs: [.failed("run:0a", for: "m1", reasonCode: RunFailure.unconfirmedCode, status: "reconciling_external_result")],
            texts: ["text:m1": question]
        )
        state.executions["run:0a"] = steps(runId: "run:0a", start: start)
        return state
    }

    public static func failedBeforeStarting(reasonCode: String = "PI_MODEL_UNAVAILABLE") -> DemoChatState {
        let start = todayAt(14, 48)
        return osaka(
            messages: [message("m1", 1, role: "owner", runId: "run:0a", at: start)],
            runs: [.failed("run:0a", for: "m1", reasonCode: reasonCode)],
            texts: ["text:m1": question]
        )
    }

    public static func held() -> DemoChatState {
        var state = answered()
        let until = now.addingTimeInterval(8)
        let detail = DoneAction.Detail(zh: "发邮件", en: "Send mail", ja: "メールを送る")
        state.held[osakaThreadId] = ["田中", "山田", "佐藤"].enumerated().map { index, name in
            DoneAction(entryId: "held-\(index)", threadId: osakaThreadId, tool: "mail_send", detail: detail, title: "给\(name)发邀请信", state: .waiting, undo: .withdrawable, basis: .approved, createdAt: Date(), holdUntil: until)
        }
        return state
    }

    static let fruits = ["苹果", "香蕉", "橘子", "葡萄", "西瓜", "草莓", "樱桃", "芒果", "菠萝", "柠檬", "石榴", "桃子"]

    public static func fruitList() -> DemoChatState {
        let start = todayAt(14, 48)
        return osaka(
            messages: [
                message("m1", 1, role: "owner", at: start),
                message("m2", 2, role: "agent", at: start.addingTimeInterval(13)),
            ],
            runs: [],
            texts: ["text:m1": "这周买哪些水果", "text:m2": "这周的水果：\n\n" + fruits.map { "- \($0)" }.joined(separator: "\n")]
        )
    }

    public static let middleRunId = "run:fruits"

    public static func severalRounds(removals: Int = 0, without gone: Set<String> = [], offersDeletion: Bool = false) -> DemoChatState {
        let start = todayAt(14, 30)
        let asked = [(run: "run:ask", asked: "把聊水果的那轮删掉", answered: "找到今天聊买水果的那一轮，点下面的按钮看看会删掉什么。")]
        let said: [(run: String, asked: String, answered: String)] = [
            ("run:osaka", question, answer),
            (middleRunId, "这周买哪些水果", "这周买苹果、葡萄和橘子，都是当季的。"),
            ("run:rain", "明天会下雨吗", "明天不下雨，最高 18 度。"),
        ] + (offersDeletion ? asked : [])
        var messages: [[String: Any]] = []
        var texts: [String: String] = ["title:\(osakaThreadId)": "周五去大阪"]
        for (index, round) in said.enumerated() where !gone.contains(round.run) {
            let at = start.addingTimeInterval(Double(index) * 300)
            for (place, line) in [("owner", round.asked), ("agent", round.answered)].enumerated() {
                let sequence = index * 2 + place + 1
                let offer = round.run == "run:ask" && line.0 == "agent" ? deletionOffer(gone: gone.contains(middleRunId)) : nil
                messages.append(message("m\(sequence)", sequence, role: line.0, runId: round.run, at: at.addingTimeInterval(Double(place) * 13), options: offer))
                texts["text:m\(sequence)"] = line.1
            }
        }
        var state = DemoChatState()
        let base = thread(osakaThreadId, title: "周五去大阪", updated: todayAt(14, 50), revision: 3 + removals, removal: removals)
        state.threads = [decode(base)]
        state.details[osakaThreadId] = detail(base, messages: messages, runs: said.enumerated().filter { !gone.contains($0.element.run) }.map { .done($0.element.run, for: "m\($0.offset * 2 + 1)") })
        state.texts = texts
        return state
    }

    private static func deletionOffer(gone: Bool) -> [String: Any] {
        [
            "setId": "set-deletion",
            "items": [
                [
                    "optionId": "launch:delete_chats", "label": "看看会删掉什么", "reason": NSNull(), "action": NSNull(), "launch": "delete_chats",
                    "chatDeletion": gone ? NSNull() : ["threadId": osakaThreadId, "messageIds": ["m3"], "days": NSNull()] as [String: Any],
                    "state": gone ? "stale" : "open",
                ],
            ] as [[String: Any]],
        ]
    }

    static let mixedWhy = """
    因为微信里「打开文件」那一步不会运行网页脚本，所以想让它能玩，只能给它一个网址。放网址就要找地方托管，我按手头能用的挨个试过：

    - **GitHub 新建仓库**：不行，你的 GitHub 连接没有创建仓库的权限（返回 403）。
    - **云端浏览器登 GitHub**：没登录，保险箱里也没有 GitHub 账号密码。
    - **catbox.moe**：最后剩下的路——匿名公开文件站，不用注册，传上去就返回一个 `https://files.catbox.moe/xxx.html` 的链接，微信点链接就是网页，能跑脚本。所以选了它。
    """
    static let mixedTrip = """
    # 周末去箱根，两天一晚的安排
    我按你说的「不赶、能泡汤、少换车」排了一版（天气看的是周五晚上的预报）。下面先说结论，再说每段怎么走。
    ## 第一天：新宿出发，中午到强罗
    1. 坐小田急浪漫特快，从新宿直达箱根汤本，约 85 分钟
       - 靠左的 A 座能看到富士山，晴天才有
       - 票在 `EMot` 里买，座位先到先得
    2. 换登山电车到强罗，车上会折返三次，慢慢爬上去
    3. 行李交给「箱根のキャリーサービス」，当天送到旅馆

    ## 住哪里，以及为什么没有选最便宜的那一家旅馆
    > 你上次说过：房间里要有自己的汤池，晚饭不要太晚。

    - **强羅花扇**：每间带露天汤池，18:00 开饭，评分4.7，两人约 9.8 万日元。

    - **箱根湯本ホテル**：便宜一半，但汤池是公用的。
    - 订单页在 `https://www.odakyu-travel.co.jp/hakone/2027/detail.html`，或者看[官方说明](https://example.com)。

    ### 当天的时间表
    ```json
    { "depart": "09:20", "arrive": "10:45", "seat": "A" }
    ```
    8. 大涌谷看火山口
    9. 坐海盗船到元箱根
    10. 走一段旧街道，约 40 分钟，回到汤本坐车
    11. 晚上 19:30 前到新宿
    """

    public static func mixedWords() -> DemoChatState {
        let start = todayAt(14, 20)
        let said = [
            ("owner", "为什么我把这个 HTML 文件转发到微信，然后在微信里面打开的时候就用不了呢？只有一个空白的页面"),
            ("agent", mixedWhy),
            ("owner", "好，先这样。周末想去箱根，帮我排一下"),
            ("agent", mixedTrip),
        ]
        return osaka(
            messages: said.enumerated().map { message("m\($0.offset)", $0.offset + 1, role: $0.element.0, at: start.addingTimeInterval(Double($0.offset) * 90)) },
            runs: [],
            texts: Dictionary(uniqueKeysWithValues: said.enumerated().map { ("text:m\($0.offset)", $0.element.1) })
        )
    }

    public static let mixedQuotesAnswer = """
    下面是手冲咖啡的换算。

    先说粉水比：一壶咖啡的水量 ÷ 粉量，大约十五就合适，喜欢浓一点就往十三靠。袋子上印的“适合手冲"指的是磨得多粗，跟豆子好坏没有关系，换了磨豆机要重新试。

    再说时间：从倒水到滴完的秒数 ÷ 倒水次数，就是每一段该等多久，“等水面降下去"再倒下一次，水柱别冲到滤纸边上，不然喝起来会发涩。

    - **“闷蒸三十秒”**：这是为了让新鲜豆子先“排一排气"，水只要刚好打湿咖啡粉，等到表面不再鼓泡。
    """

    public static func mixedQuotes() -> DemoChatState {
        let start = todayAt(14, 20)
        return osaka(
            messages: [message("m1", 1, role: "owner", at: start), message("m2", 2, role: "agent", at: start.addingTimeInterval(12))],
            runs: [],
            texts: ["text:m1": "手冲咖啡怎么算水量", "text:m2": mixedQuotesAnswer]
        )
    }

    public static let changedFileId = "garden-3"
    public static let freshFileId = "rules-1"

    public static func changedFile() -> DemoChatState {
        let start = todayAt(14, 56)
        var reply = message("m2", 2, role: "agent", at: start.addingTimeInterval(40))
        reply["files"] = [
            ["fileId": changedFileId, "name": "sunflower-garden.html", "kind": "web", "mediaType": "text/html", "sizeBytes": 4_096, "version": 3],
            ["fileId": freshFileId, "name": "rules.md", "kind": "document", "mediaType": "text/markdown", "sizeBytes": 512, "version": 1],
        ] as [[String: Any]]
        return osaka(
            messages: [message("m1", 1, role: "owner", at: start), reply],
            runs: [],
            texts: ["text:m1": "把向日葵改成晶能塔，再加一个冰塔，顺便写份玩法说明", "text:m2": "改好了：向日葵换成了晶能塔，加了冰塔；玩法说明另写在 rules.md。"]
        )
    }

    public static let fileNoteRunId = "run:own:demo-stopped"
    public static let fileNoteMessageId = "m3"

    public static func fileNote() -> DemoChatState {
        fileNote([changedNoteFile], text: "这一轮改了 1 个文件，Himawari 没提：sunflower-garden.html")
    }

    public static func fileNotes() -> DemoChatState {
        fileNote([
            changedNoteFile,
            ["fileId": "cover-2", "name": "cover.png", "kind": "image", "mediaType": "image/png", "sizeBytes": 2_048, "version": 2],
            ["fileId": "log-2", "name": "travel-log.csv", "kind": "data", "mediaType": "text/csv", "sizeBytes": 3_400_000, "version": 2],
        ], text: "这一轮改了 3 个文件，Himawari 没提：sunflower-garden.html、cover.png、travel-log.csv")
    }

    private static var changedNoteFile: [String: Any] {
        ["fileId": changedFileId, "name": "sunflower-garden.html", "kind": "web", "mediaType": "text/html", "sizeBytes": 4_096, "version": 3]
    }

    private static func fileNote(_ files: [[String: Any]], text: String) -> DemoChatState {
        let start = todayAt(14, 56)
        var note = message(fileNoteMessageId, 3, role: "system", runId: fileNoteRunId, at: start.addingTimeInterval(120))
        note["files"] = files
        return osaka(
            messages: [
                message("m1", 1, role: "owner", runId: fileNoteRunId, at: start),
                message("m2", 2, role: "agent", runId: fileNoteRunId, at: start.addingTimeInterval(20)),
                note,
            ],
            runs: [.failed(fileNoteRunId, for: "m1", reasonCode: "PI_FINAL_ANSWER_INCOMPLETE")],
            texts: [
                "text:m1": "把向日葵改成晶能塔，再加一个冰塔",
                "text:m2": "好，我先看一下现在的代码，马上改。",
                "text:\(fileNoteMessageId)": text,
            ]
        )
    }

    static let photoIcons: [IconName] = [.cloud, .camera, .car, .compass, .bolt, .calendar, .mapPin, .folder]

    public static func attachments(photos count: Int) -> DemoChatState {
        let start = todayAt(10, 8)
        let photos = (0..<count).map { index in
            MessageAttachment(name: "IMG_\(4210 + index).jpg", ref: "demo-photo-\(index)", bytes: 2_400_000 + index * 1_000, kind: .image)
        }
        let original = "payload:chat-file:" + String(repeating: "a", count: 64)
        let file = MessageAttachment(name: "AGENTS.md", ref: "demo-file-agents", bytes: 8_192, kind: .text, original: original)
        let place = SharedPlace(latitude: 35.73157, longitude: 139.71088, accuracy: 30, address: "东京都丰岛区南池袋 1 丁目")
        let text = MessageAttachments.compose(text: "今天拍的这些，帮我整理一下", attachments: photos + [file], places: [place])
        var state = osaka(messages: [message("m1", 1, role: "owner", at: start)], runs: [], texts: ["text:m1": text])
        for (index, photo) in photos.enumerated() {
            state.photos[photo.ref] = photoIcons[index % photoIcons.count]
        }
        state.keptSentFiles = [(original: original, name: file.name, text: "# 项目规则\n\n先读项目说明，再动手。")]
        return state
    }

    public static let heldFileRunId = "run:inbox:demo-wps"

    public static func heldFile() -> DemoChatState {
        let start = todayAt(18, 2)
        return osaka(
            messages: [
                message("m1", 1, role: "owner", runId: "run:own:demo-game", at: start),
                message("m2", 2, role: "agent", runId: "run:own:demo-game", at: start.addingTimeInterval(40)),
                message("m3", 3, role: "agent", runId: heldFileRunId, at: start.addingTimeInterval(540)),
            ],
            runs: [.done("run:own:demo-game", for: "m1"), .done(heldFileRunId, for: nil)],
            texts: [
                "text:m1": "把游戏里的植物改成守卫吧",
                "text:m2": "改好了，植物换成了守卫，阳光换成了晶能。",
                "text:m3": "Google 发来提醒：你的账号在一台新电脑上登录了 WPS。如果不是你本人，建议马上改密码。",
            ]
        )
    }

    public static func deletingFiles() -> DemoChatState {
        let start = todayAt(18, 2)
        let runId = "run:own:demo-covers"
        return osaka(
            messages: [
                message("m1", 1, role: "owner", runId: runId, at: start),
                message("m2", 2, role: "agent", runId: runId, at: start.addingTimeInterval(20)),
            ],
            runs: [.done(runId, for: "m1")],
            texts: ["text:m1": "旧封面不要了，清一下", "text:m2": "找到两张旧封面，你看一眼再删。"]
        )
    }

    static let lineRunId = "run:line:demo-mail"

    public static func fromLine() -> DemoChatState {
        let start = todayAt(18, 20)
        var asked = message("m1", 1, role: "owner", runId: "run:line:demo-invite", at: start)
        var answered = message("m2", 2, role: "agent", runId: "run:line:demo-invite", at: start.addingTimeInterval(20))
        var mail = message("m3", 3, role: "owner", runId: lineRunId, at: start.addingTimeInterval(120))
        asked["fromChatApp"] = "LINE"
        answered["sentToChatApp"] = "LINE"
        mail["fromChatApp"] = "LINE"
        return osaka(
            messages: [asked, answered, mail],
            runs: [.done("run:line:demo-invite", for: "m1"), .waiting(lineRunId, for: "m3")],
            texts: [
                "text:m1": "周六 7 点，银座那家寿司，四个人，来不来？",
                "text:m2": "你周六 6 点前都空着，7 点能去。从你家过去大约 25 分钟。要我记进日历吗？",
                "text:m3": "给寿司店写信，订周六 7 点，四位",
            ]
        )
    }

    public static let phoneCardRunId = "run:own:demo-phone-card"

    public static func phoneCard() -> DemoChatState {
        osaka(
            messages: [message("m1", 1, role: "owner", runId: phoneCardRunId, at: todayAt(18, 2))],
            runs: [.waiting(phoneCardRunId, for: "m1")],
            texts: ["text:m1": "帮我订鮨みなと，周六晚上，两个人，七点左右"]
        )
    }

    public static let bookingRunId = "run:own:demo-booking"

    public static func booking() -> DemoChatState {
        let start = todayAt(18, 2)
        return osaka(
            messages: [message("m1", 1, role: "owner", runId: bookingRunId, at: start)],
            runs: [.waiting(bookingRunId, for: "m1")],
            texts: ["text:m1": "订 12 月 29 日晚上 6 点半，两个人的烤肉"]
        )
    }

    public static func signUp() -> DemoChatState {
        osaka(
            messages: [message("m1", 1, role: "owner", runId: bookingRunId, at: todayAt(18, 2))],
            runs: [.waiting(bookingRunId, for: "m1", status: "awaiting_approval")],
            texts: ["text:m1": "帮我在天气网站弄个免费的账号，以后你查天气用"]
        )
    }

    public static func appPage() -> DemoChatState {
        osaka(
            messages: [message("m1", 1, role: "owner", runId: bookingRunId, at: todayAt(18, 2))],
            runs: [.waiting(bookingRunId, for: "m1", status: "awaiting_approval")],
            texts: ["text:m1": "把周末要买的东西记成一页，放进笔记里的那个清单"]
        )
    }

    public static let paymentRunId = "run:own:demo-payment"

    public static func payment() -> DemoChatState {
        let start = todayAt(18, 2)
        return osaka(
            messages: [message("m1", 1, role: "owner", runId: paymentRunId, at: start)],
            runs: [.waiting(paymentRunId, for: "m1")],
            texts: ["text:m1": "上次那款咖啡豆，再买两包"]
        )
    }

    public static let handOverRunId = "run:own:demo-hand-over"

    public static func handOver(stepLeavesWaiting: Bool = false) -> DemoChatState {
        let start = todayAt(14, 48)
        var state = osaka(
            messages: [message("m1", 1, role: "owner", runId: handOverRunId, at: start)],
            runs: [.waiting(handOverRunId, for: "m1", status: stepLeavesWaiting ? "running" : "awaiting_approval")],
            texts: ["text:m1": "帮我登录这个网站，看看有没有新消息"]
        )
        state.executions[handOverRunId] = handOverStep(waiting: true)
        return state
    }

    public static func passwordFor(_ words: String) -> DemoChatState {
        osaka(
            messages: [message("m1", 1, role: "owner", runId: handOverRunId, at: todayAt(18, 2))],
            runs: [.waiting(handOverRunId, for: "m1", status: "awaiting_approval")],
            texts: ["text:m1": words]
        )
    }

    private static func handOverStep(waiting: Bool) -> [ExecutionRecord] {
        [
            ExecutionRecord(id: "h0", sequence: 0, itemId: "hand-over", kind: .status, phase: .updated, name: BrowserPlace.ownComputer.recordName, occurredAt: todayAt(14, 48).addingTimeInterval(9)),
            ExecutionRecord(id: "h1", sequence: 1, itemId: "hand-over", kind: .tool, phase: waiting ? .waiting : .started, name: ProcessStep.browserToolName, occurredAt: todayAt(14, 48).addingTimeInterval(9), activity: "请你接手：在手机上输入账号密码", activityIcon: "hand-stop", input: #"{"action":"hand_over"}"#),
        ]
    }

    @MainActor
    public static func setHandOverStep(waiting: Bool, in store: ChatStore) {
        store.executions[handOverRunId] = handOverStep(waiting: waiting)
        let run: DemoRun = waiting
            ? .waiting(handOverRunId, for: "m1", status: "running")
            : .step(handOverRunId, for: "m1", "请你接手：在手机上输入账号密码", icon: "hand-stop", since: todayAt(14, 48).addingTimeInterval(9))
        show(run, in: store)
    }

    @MainActor
    static func show(_ run: DemoRun, in store: ChatStore) {
        guard let detail = store.details[osakaThreadId] else { return }
        let runs = detail.runs.map { $0.runId == run.runId ? run.summary(revision: $0.revision) : $0 }
        store.details[osakaThreadId] = ThreadDetail(thread: detail.thread, messages: detail.messages, runs: runs, nextSequence: nil)
    }

    public static let opensSiteRunId = "run:own:demo-opens-site"

    public static func opensSite(waiting: Bool = true) -> DemoChatState {
        let start = todayAt(14, 20)
        var state = osaka(
            messages: [message("m1", 1, role: "owner", runId: opensSiteRunId, at: start)],
            runs: [waiting ? .waiting(opensSiteRunId, for: "m1") : .step(opensSiteRunId, for: "m1", "用浏览器打开 jal.co.jp", icon: "world-search", since: start.addingTimeInterval(4))],
            texts: ["text:m1": "用我的 Chrome 看一下 JAL 的里程"]
        )
        state.executions[opensSiteRunId] = [
            ExecutionRecord(id: "s1", sequence: 1, itemId: "open-site", kind: .tool, phase: waiting ? .waiting : .started, name: ProcessStep.browserToolName, occurredAt: start.addingTimeInterval(4), activity: "用浏览器打开 jal.co.jp", activityIcon: "world-search", input: #"{"action":"open"}"#),
        ]
        return state
    }

    public static func opensMacApp() -> DemoChatState {
        let start = todayAt(14, 20)
        return osaka(
            messages: [message("m1", 1, role: "owner", runId: opensSiteRunId, at: start)],
            runs: [.waiting(opensSiteRunId, for: "m1")],
            texts: ["text:m1": "把家庭账本里 10 月的房租改成 12.5 万"]
        )
    }

    public static let browsingRunId = "run:own:demo-browsing"

    public static func beforeTheBrowserStarts() -> DemoChatState {
        let start = todayAt(14, 48)
        var state = osaka(
            messages: [message("m1", 1, role: "owner", runId: browsingRunId, at: start)],
            runs: [.step(browsingRunId, for: "m1", "在看日历", icon: "calendar", since: start)],
            texts: ["text:m1": "查一下周五去大阪的车票"]
        )
        state.executions[browsingRunId] = [
            ExecutionRecord(id: "b1", sequence: 1, itemId: "calendar", kind: .tool, phase: .started, name: "calendar", occurredAt: start, activity: "在看日历", activityIcon: "calendar"),
        ]
        return state
    }

    @MainActor
    public static func startTheBrowser(in store: ChatStore) {
        let start = todayAt(14, 48)
        show(.step(browsingRunId, for: "m1", "在看车票网页", icon: "world-search", since: start.addingTimeInterval(3)), in: store)
        store.executions[browsingRunId] = [
            ExecutionRecord(id: "b1", sequence: 1, itemId: "calendar", kind: .tool, phase: .started, name: "calendar", occurredAt: start, activity: "在看日历", activityIcon: "calendar"),
            ExecutionRecord(id: "b2", sequence: 2, itemId: "calendar", kind: .tool, phase: .completed, name: "calendar", occurredAt: start.addingTimeInterval(2), activity: "看了日历", activityIcon: "calendar"),
            ExecutionRecord(id: "b3", sequence: 3, itemId: "page", kind: .tool, phase: .started, name: ProcessStep.browserToolName, occurredAt: start.addingTimeInterval(3), activity: "在看车票网页", activityIcon: "world-search", input: #"{"action":"open"}"#),
            ExecutionRecord(id: "b4", sequence: 4, itemId: "page", kind: .status, phase: .updated, name: BrowserPlace.ownComputer.recordName, occurredAt: start.addingTimeInterval(3)),
        ]
    }

    public static let onlineConsentRunId = "run:online-consent"

    public static func onlineConsent(asking: String, saying: String) -> DemoChatState {
        let start = todayAt(10, 0)
        return osaka(
            messages: [
                message("m1", 1, role: "owner", runId: onlineConsentRunId, at: start),
                message("m2", 2, role: "agent", runId: onlineConsentRunId, at: start.addingTimeInterval(20)),
            ],
            runs: [.waiting(onlineConsentRunId, for: "m1")],
            texts: ["text:m1": asking, "text:m2": saying]
        )
    }

    public static let macChromeRunId = "run:own:demo-mac-chrome"

    public static func macChrome(away: Bool) -> DemoChatState {
        let start = todayAt(18, 2)
        return osaka(
            messages: [message("m1", 1, role: "owner", runId: macChromeRunId, at: start)]
                + (away ? [message("m2", 2, role: "agent", runId: macChromeRunId, at: start.addingTimeInterval(14))] : []),
            runs: [away ? .done(macChromeRunId, for: "m1") : .waiting(macChromeRunId, for: "m1")],
            texts: ["text:m1": "查 12 月 29 日东京到大阪的航班", "text:m2": "jal.example 不让云端浏览器进，要用你 Mac 的 Chrome，但 Mac 现在没连着。"]
        )
    }

    public static let phoneAppRunId = "run:own:demo-phone-app"

    public static func phoneApp() -> DemoChatState {
        osaka(
            messages: [message("m1", 1, role: "owner", runId: phoneAppRunId, at: todayAt(18, 2))],
            runs: [.waiting(phoneAppRunId, for: "m1")],
            texts: ["text:m1": "我手机还剩多少空间？"]
        )
    }

    public static let accessRunIds = ["run:own:demo-access-calendar", "run:own:demo-access-folder", "run:own:demo-access-settings", "run:own:demo-access-mac"]

    public static func accessCards() -> DemoChatState {
        let start = todayAt(10, 2)
        let said = [
            ("明天上午有什么安排？", "要看你的日历，在下面点一下。"),
            ("帮我找一下租房合同", "要先选一个文件夹。"),
            ("这周走了多少路，顺便看看附近有没有药店", "位置现在关着，开了我接着查。"),
            ("Mac 上那个简历改好了吗", "简历在 Mac 上，要在那边选文件夹。"),
        ]
        let minute: TimeInterval = 60
        let messages = accessRunIds.enumerated().flatMap { at, runId in
            [
                message("q\(at)", at * 2 + 1, role: "owner", runId: runId, at: start.addingTimeInterval(Double(at) * 5 * minute)),
                message("a\(at)", at * 2 + 2, role: "agent", runId: runId, at: start.addingTimeInterval(Double(at) * 5 * minute + 8)),
            ]
        }
        let texts = said.enumerated().flatMap { at, words in [("text:q\(at)", words.0), ("text:a\(at)", words.1)] }
        return osaka(
            messages: messages,
            runs: accessRunIds.enumerated().map { .done($1, for: "q\($0)") },
            texts: Dictionary(uniqueKeysWithValues: texts)
        )
    }

    static let longTripLines = 40

    public static func longTrip() -> DemoChatState {
        let start = todayAt(14, 52)
        let lines = (1...longTripLines).map { "- 第\($0)站：到站后先确认下一班车的站台" }.joined(separator: "\n")
        return osaka(
            messages: [
                message("m1", 1, role: "owner", at: start),
                message("m2", 2, role: "agent", at: start.addingTimeInterval(21)),
            ],
            runs: [],
            texts: ["text:m1": "把一路上要换的车都列出来", "text:m2": "一路上要换的车：\n\n" + lines]
        )
    }

    public static func owed() -> DemoChatState {
        let start = todayAt(14, 48)
        var reply = message("m2", 2, role: "agent", runId: "run:0a", at: start.addingTimeInterval(13))
        reply["owedNotices"] = [["itemId": "owed-dinner", "missing": "打电话"]]
        return osaka(
            messages: [message("m1", 1, role: "owner", at: start), reply],
            runs: [.done("run:0a", for: "m1")],
            texts: ["text:m1": "那家店只接电话，帮我订位。", "text:m2": "我还打不了电话，先欠着。"]
        )
    }

    public static func waiting() -> DemoChatState {
        let start = todayAt(8, 5)
        var reply = message("m2", 2, role: "agent", runId: "run:0a", at: start.addingTimeInterval(21))
        reply["waitNotices"] = [["itemId": "wait-news", "tool": "联网搜索"]]
        return osaka(
            messages: [message("m1", 1, role: "owner", at: start), reply],
            runs: [.done("run:0a", for: "m1")],
            texts: ["text:m1": "今日新闻", "text:m2": "联网搜索现在坏了，换读网页也没读到今天的新闻。我等着它，好了就接着办。"]
        )
    }

    static let quotedStop = "第6站"
    static let quotedWordsQuestion = "这一站有电梯吗"

    public static func quotedWords() -> DemoChatState {
        let start = todayAt(14, 58)
        var state = longTrip()
        let trip = state.texts["text:m2"] ?? ""
        let place = (trip as NSString).range(of: quotedStop)
        let words = PickedWords.find(place, of: trip, in: trip)
        let before = state.details[osakaThreadId]?.messages ?? []
        let asked: [ThreadMessage] = [
            decode(message("m3", 3, role: "owner", at: start)),
            decode(message("m4", 4, role: "agent", at: start.addingTimeInterval(9))),
        ]
        if let detail = state.details[osakaThreadId] {
            state.details[osakaThreadId] = ThreadDetail(thread: detail.thread, messages: before + asked, runs: detail.runs, nextSequence: nil)
        }
        state.texts["text:m3"] = MessageReply.compose(replyingTo: "m2", picked: words, text: quotedWordsQuestion)
        state.texts["text:m4"] = "有，出站口左手边就是。"
        return state
    }

    public static func memoryNoticed() -> DemoChatState {
        let start = todayAt(14, 48)
        var reply = message("m2", 2, role: "agent", runId: "run:0a", at: start.addingTimeInterval(13))
        reply["memoryNotices"] = [
            ["batchId": "cascade:demo", "kind": "cascade", "changed": 2, "trashed": 0, "unsure": 1, "stale": 0],
            ["batchId": "dream:demo", "kind": "dream", "changed": 1, "trashed": 1, "unsure": 0, "stale": 0],
            ["batchId": "memory-import-demo", "kind": "import", "stored": 86, "changed": 0, "trashed": 0, "unsure": 0, "stale": 0],
        ]
        var state = osaka(
            messages: [message("m1", 1, role: "owner", at: start), reply],
            runs: [.done("run:0a", for: "m1")],
            texts: ["text:m1": question, "text:m2": answer]
        )
        state.executions["run:0a"] = steps(runId: "run:0a", start: start)
        return state
    }

    public static func forwardedLetter() -> DemoChatState {
        let start = todayAt(9, 12)
        var reply = message("m2", 2, role: "agent", runId: "run:0a", at: start.addingTimeInterval(13))
        reply["letters"] = [["mailId": "mail-forwarded", "sender": "owner"]]
        var state = osaka(
            messages: [message("m1", 1, role: "owner", at: start.addingTimeInterval(-60)), reply],
            runs: [.done("run:0a", for: "m1")],
            texts: ["text:m1": "一会儿转你一封信", "text:m2": "你转来的信看完了：山田的报价，星期五之前要回。"]
        )
        state.executions["run:0a"] = steps(runId: "run:0a", start: start)
        return state
    }

    public static func aboutProject(_ projectId: String) -> DemoChatState {
        let start = todayAt(14, 48)
        var first = message("m2", 2, role: "agent", at: start.addingTimeInterval(13))
        first["projects"] = [projectId]
        var latest = message("m4", 4, role: "agent", at: start.addingTimeInterval(1_800))
        latest["projects"] = [projectId]
        return osaka(
            messages: [
                message("m1", 1, role: "owner", at: start),
                first,
                message("m3", 3, role: "owner", at: start.addingTimeInterval(1_700)),
                latest,
            ],
            runs: [],
            texts: ["text:m1": "做一个家里用的账本网页", "text:m2": "开工了，做好了告诉你。", "text:m3": "怎么样了", "text:m4": "看下面这张卡。"]
        )
    }

    public static func projectTalk() -> DemoChatState {
        let start = todayAt(14, 48)
        var asked = message("m1", 1, role: "owner", at: start)
        asked["saidInMainChat"] = true
        var moved = message("m6", 6, role: "agent", at: start.addingTimeInterval(1_903))
        moved["moved"] = ["direction": "to_main", "projectId": "project:board", "project": "团队任务板"]
        return osaka(
            messages: [
                asked,
                message("m2", 2, role: "agent", at: start.addingTimeInterval(13)),
                message("m3", 3, role: "owner", at: start.addingTimeInterval(1_700)),
                message("m4", 4, role: "agent", at: start.addingTimeInterval(1_713)),
                message("m5", 5, role: "owner", at: start.addingTimeInterval(1_900)),
                moved,
                message("m7", 7, role: "agent", at: start.addingTimeInterval(9_000), options: options("set-7", state: "open", [
                    ("o1", "换个时区", nil),
                ])),
            ],
            runs: [],
            texts: [
                "text:m5": "明天早上八点提醒我带伞", "text:m6": "转给主对话了。",
                "text:m7": "又多了两样能用的：评论里能提到人，图片点开就能看。有一处我先定了：旧表格没写时区，按日本时间算。",
                "text:m1": "做一个团队用的任务板", "text:m2": "开工了，先做能登录、能建任务。",
                "text:m3": "首页先看我自己的任务", "text:m4": "好，首页改成先看你自己的，拖动卡片不受影响。",
            ]
        )
    }

    public static func projectLineTalk() -> DemoChatState {
        let start = todayAt(14, 48)
        return osaka(
            messages: [
                message("m1", 1, role: "owner", at: start),
                message("m2", 2, role: "agent", at: start.addingTimeInterval(13)),
            ],
            runs: [],
            texts: ["text:m1": "拖动的时候卡片别变透明", "text:m2": "好，拖动时卡片保持原样，只加一点阴影。"]
        )
    }

    public static func projectTalkStarted() -> DemoChatState {
        let start = todayAt(14, 48)
        return osaka(
            messages: [
                message("m1", 1, role: "owner", at: start),
                message("m2", 2, role: "agent", at: start.addingTimeInterval(13)),
            ],
            runs: [],
            texts: ["text:m1": "做一个旅行分账的小工具", "text:m2": "收到，先定计划。"]
        )
    }

    public static func skillSaved() -> DemoChatState {
        let start = todayAt(14, 48)
        var reply = message("m2", 2, role: "agent", runId: "run:0a", at: start.addingTimeInterval(13))
        reply["skillNotices"] = [["name": "expense-report", "title": "做报销表", "version": 1]]
        return osaka(
            messages: [message("m1", 1, role: "owner", at: start), reply],
            runs: [.done("run:0a", for: "m1")],
            texts: ["text:m1": "把刚才的做法存成技能", "text:m2": "存好了，下次做报销表就照这个来。"]
        )
    }

    public static func soulChanged(inUse: Bool = true) -> DemoChatState {
        let start = todayAt(14, 48)
        var reply = message("m2", 2, role: "agent", runId: "run:0a", at: start.addingTimeInterval(13))
        reply["soulNotices"] = [[
            "version": 2,
            "current": inUse,
            "changes": [["before": "先给结论，再补必要的细节。简单的事几句话说完，不堆标题和列表。", "after": "只说结论。要细节时再展开。"]],
        ]]
        return osaka(
            messages: [message("m1", 1, role: "owner", at: start), reply],
            runs: [.done("run:0a", for: "m1")],
            texts: ["text:m1": "以后跟我说话只说结论，我要细节再问你", "text:m2": "改好了，以后只说结论。"]
        )
    }

    public static let namableSkills = [
        NamedSkill(name: "expense-report", title: "做报销表", description: "把收据整理成报销表时用"),
        NamedSkill(name: "documents", title: "做文档", description: "做 Word、Excel、PDF，或读 PDF 时用"),
    ]

    public static func skillNamed() -> DemoChatState {
        let start = todayAt(14, 48)
        return osaka(
            messages: [message("m1", 1, role: "owner", at: start), message("m2", 2, role: "agent", at: start.addingTimeInterval(13))],
            runs: [],
            texts: ["text:m1": NamedSkill.compose(namableSkills.first, text: "这个月的收据也做一份"), "text:m2": "做好了，12 张收据，分类小计都在表里。"]
        )
    }

    public static func formatted() -> DemoChatState {
        let start = todayAt(14, 48)
        return osaka(
            messages: [
                message("m1", 1, role: "owner", at: start),
                message("m2", 2, role: "agent", at: start.addingTimeInterval(13)),
            ],
            runs: [],
            texts: ["text:m1": question, "text:m2": answerFormatted]
        )
    }

    static let tableQuestion = "用刚才说的中冰合作做个表格，再把表格的写法给我"
    static let tableAnswer = """
    用刚才说的中冰合作做例子，下面就是 Markdown 表格的样子：

    | 领域 | 内容 | 时间 |
    | --- | --- | --- |
    | 自贸协定 | 中国与欧洲国家签的第一个 FTA | 2013 年签署，2014 年 7 月生效 |
    | 贸易额 | 4.8 亿美元，同比增 20.8% | 2025 年 |
    | 地热合作 | 冰岛给中国做地热技术培训 | 1979 年起 |
    | 直航 | 北京—哥本哈根—雷克雅未克 | 2026 年 10 月 26 日 |
    | 高层往来 | 冰岛总理正式访华 | 2027 年 1 月 5–11 日 |

    下面是我写这个表格时用的原始写法，你可以照着改：

    ```
    | 领域 | 内容 | 时间 |
    |---|---|---|
    | 自贸协定 | 中国与欧洲国家签的第一个 FTA | 2013 年签署，2014 年 7 月生效 |
    | 贸易额 | 4.8 亿美元，同比增 20.8% | 2025 年 |
    ```

    用程序拼也行：

    ```python
    rows = [["贸易额", "4.8 亿美元"], ["直航", "2026 年 10 月 26 日"]]
    print("\\n".join(f"| {a} | {b} |" for a, b in rows))
    ```

    第一行是表头，第二行是分隔线（竖线和减号），从第三行开始是数据；每列之间用竖线隔开，两边不一定要加空格。
    """

    public static func tableWithCode() -> DemoChatState {
        table(tableQuestion, tableAnswer)
    }

    public static func phraseTable() -> DemoChatState {
        table(phraseQuestion, phraseAnswer)
    }

    public static func laptopTable() -> DemoChatState {
        table(laptopQuestion, laptopAnswer)
    }

    private static func table(_ asked: String, _ said: String) -> DemoChatState {
        let start = todayAt(14, 48)
        return osaka(
            messages: [
                message("m1", 1, role: "owner", at: start),
                message("m2", 2, role: "agent", at: start.addingTimeInterval(13)),
            ],
            runs: [],
            texts: ["text:m1": asked, "text:m2": said]
        )
    }

    public static func rich() -> DemoChatState {
        let start = todayAt(14, 48)
        return osaka(
            messages: [
                message("m1", 1, role: "owner", at: start),
                message("m2", 2, role: "agent", at: start.addingTimeInterval(13)),
            ],
            runs: [],
            texts: ["text:m1": richQuestion, "text:m2": richAnswer]
        )
    }

    static let replyAnswer = "周五大阪晴转多云，最高 18 度，傍晚降温明显。"
    static let replyQuestion = "那要带外套吗？"
    static let replyAnswerTwo = "要带。傍晚会降到 9 度左右，一件薄外套就够。"
    static let replyToGone = "这条也帮我记一下"

    public static func empty() -> DemoChatState {
        osaka(messages: [], runs: [], texts: [:])
    }

    public static func replied() -> DemoChatState {
        let start = todayAt(14, 48)
        return osaka(
            messages: [
                message("m1", 1, role: "owner", at: start),
                message("m2", 2, role: "agent", at: start.addingTimeInterval(13)),
                message("m3", 3, role: "owner", at: start.addingTimeInterval(60)),
                message("m4", 4, role: "agent", at: start.addingTimeInterval(70)),
                message("m5", 5, role: "owner", at: start.addingTimeInterval(120)),
            ],
            runs: [],
            texts: [
                "text:m1": question,
                "text:m2": replyAnswer,
                "text:m3": MessageReply.compose(replyingTo: "m2", text: replyQuestion),
                "text:m4": replyAnswerTwo,
                "text:m5": MessageReply.compose(replyingTo: "m0", text: replyToGone),
            ]
        )
    }


    static let releaseQuestion = "新 iPhone 什么时候发售？"
    static let releaseAnswer = "苹果还没公布日期。往年都在 9 月第二周发布、隔一周的周五开卖，照这个算大概是 9 月 18 日。"
    static let tanakaNote = "田中来信问周四下午能不能见面。你周四 15:00 以后空着。"
    static let tanakaReply = "回复 田中：周四 15:00 可以"
    static let tanakaDone = "发出去了。周四 15:00 也记进了日历。"

    public static func withOptions() -> DemoChatState {
        let start = todayAt(14, 48)
        return osaka(
            messages: [
                message("m1", 1, role: "owner", at: start),
                message("m2", 2, role: "agent", at: start.addingTimeInterval(9), options: options("set-1", state: "open", [
                    ("o1", "查哪家最便宜", nil),
                    ("o2", "发售前一天提醒我", nil),
                    ("o3", "看二手", nil),
                ])),
            ],
            runs: [],
            texts: ["text:m1": releaseQuestion, "text:m2": releaseAnswer]
        )
    }

    static let realLengthQuestion = "下周末想带爸妈去箱根住一晚，别太贵，帮我看看怎么安排，顺便把要提前订的列出来"
    static let realLengthAnswer = """
    建议**周六早上走、周日傍晚回**，周五就去、住两晚的话，房价要贵将近一半。三个人总共大约 **8 万 2 千日元**，最贵的是住宿。

    | 什么时候 | 做什么 | 三个人的钱 |
    | --- | --- | --- |
    | 周六 9:00 | 新宿坐浪漫特快到箱根汤本 | ¥7,410 |
    | 周六 11:00 | 寄存行李，坐登山电车到雕刻之森 | ¥1,410 |
    | 周六 12:30 | 午饭，强罗站旁的豆腐料理 | 约 ¥6,000 |
    | 周六 15:00 | 入住强罗的温泉旅馆，含两餐 | ¥54,000 |
    | 周日 10:00 | 缆车到大涌谷，再坐船过芦之湖 | ¥9,600 |
    | 周日 13:00 | 元箱根吃荞麦面 | 约 ¥4,500 |
    | 周日 16:20 | 从箱根汤本坐车回新宿 | 已含在周游券里 |

    **要提前订的有三样**

    1. **旅馆**：下周末只剩 4 间，周三晚上 12 点前能免费取消。
    2. **浪漫特快**：座位要指定，周六早上那班最抢手。
    3. **豆腐料理**：周末中午不接电话预约，只能网上排号，当天 10:00 开始。

    你爸爸膝盖不好，我把要爬坡的箱根神社换成了坐船，全程走路不超过 3,000 步。大涌谷有硫黄味，风大的日子缆车会停，早上 9 点我再查一次给你。
    """

    public static func realLength() -> DemoChatState {
        let start = todayAt(21, 36)
        var note = message("m3", 3, role: "system", runId: "run-hakone", at: start.addingTimeInterval(64))
        note["files"] = [["fileId": "hakone-plan", "name": "箱根两天一晚的安排和要提前订的东西.md", "kind": "text", "mediaType": "text/markdown", "sizeBytes": 6_144, "version": 2] as [String: Any]]
        return osaka(
            messages: [
                message("m1", 1, role: "owner", runId: "run-hakone", at: start),
                message("m2", 2, role: "agent", runId: "run-hakone", at: start.addingTimeInterval(62), options: options("set-hakone", state: "open", [
                    ("o1", "周三 20:00 提醒我定旅馆", "周三 20:00 提醒你定强罗的旅馆"),
                    ("o2", "周六 10:00 提醒我给豆腐料理排号", "周六 10:00 提醒你给豆腐料理排号"),
                ])),
                note,
            ],
            runs: [],
            texts: [
                "text:m1": realLengthQuestion,
                "text:m2": realLengthAnswer,
                "text:m3": "这一轮改了 1 个文件，Himawari 没提：箱根两天一晚的安排和要提前订的东西.md",
            ]
        )
    }

    public static func realLengthPick() -> ChatDeletionPick {
        let asked = [message("m1", 1, role: "owner", runId: "run-hakone", at: todayAt(21, 36))]
        let messages = try! JSONDecoder().decode([ThreadMessage].self, from: JSONSerialization.data(withJSONObject: asked))
        return .rounds(ChatRoundPick(threadId: osakaThreadId, rounds: Set(messages.map(ChatRounds.id)), messages: messages)!)
    }

    static let titlesQuestion = "这两条你觉得哪条该写进我的职业原则？"
    static let titlesAnswer = "两条都站得住，我更偏向第二条。《复利不只在钱上》讲每天多做一点，十年后差距惊人，适合提醒自己别断。《先问为什么》讲动手前先弄清真问题，你这个月三次返工都是因为跳过了这一步。"

    public static func withTwoCandidates() -> DemoChatState {
        let start = todayAt(14, 48)
        return osaka(
            messages: [
                message("m1", 1, role: "owner", at: start),
                message("m2", 2, role: "agent", at: start.addingTimeInterval(9), options: options("set-3", state: "open", [
                    ("o1", "采用《先问为什么》", nil),
                    ("o2", "采用《复利不只在钱上》", nil),
                    ("o3", "两条都要", nil),
                ])),
            ],
            runs: [],
            texts: ["text:m1": titlesQuestion, "text:m2": titlesAnswer]
        )
    }

    public static func optionChosen() -> DemoChatState {
        let start = todayAt(14, 30)
        return osaka(
            messages: [
                message("m1", 1, role: "agent", at: start, options: options("set-2", state: "stale", [
                    ("o1", tanakaReply, "给田中回邮件：周四 15:00 可以"),
                    ("o2", "回复 田中：改到周五", "给田中回邮件：改到周五"),
                    ("o3", "先记进日历", nil),
                ])),
                message("m2", 2, role: "owner", at: start.addingTimeInterval(40), chosenFrom: ["setId": "set-2", "optionId": "o1"]),
                message("m3", 3, role: "agent", at: start.addingTimeInterval(52)),
            ],
            runs: [],
            texts: ["text:m1": tanakaNote, "text:m2": tanakaReply, "text:m3": tanakaDone]
        )
    }

    public static func formattedStreaming() -> DemoChatState {
        var state = answering()
        let chunk: ExecutionText = decode(["threadId": osakaThreadId, "runId": "run:0b", "itemId": "answer", "offset": 0, "text": answerFormattedStreaming] as [String: Any])
        var reply = StreamingReply(runId: "run:0b")
        reply.apply(chunk)
        state.streaming[osakaThreadId] = [reply]
        return state
    }

    public static func sending() -> DemoChatState {
        var state = osaka(messages: [], runs: [], texts: [:])
        let created = todayAt(14, 48)
        let first = OutgoingMessage(messageId: "queued-0000000000000001", threadId: osakaThreadId, expectedRevision: 3, text: question, createdAt: created)
        let second = OutgoingMessage(messageId: "queued-0000000000000002", threadId: osakaThreadId, expectedRevision: 3, text: "顺便看下那天的天气", createdAt: created)
        state.queued = [
            decode(["message": jsonObject(first), "state": "sending", "attempts": 1]),
            decode(["message": jsonObject(second), "state": "waiting", "attempts": 1]),
        ]
        return state
    }

    private static func jsonObject(_ message: OutgoingMessage) -> Any {
        let data = try! JSONEncoder().encode(message)
        return try! JSONSerialization.jsonObject(with: data)
    }

    public static let chosenAttachments: [ChatAttachment] = [
        ChatAttachment(id: "demo-attach-1", name: "大阪行程.txt", content: .file(ChatFileOnDisk(path: "/demo/大阪行程.txt", count: 41))),
        ChatAttachment(id: "demo-attach-2", name: "酒店确认.txt", content: .file(ChatFileOnDisk(path: "/demo/酒店确认.txt", count: 18))),
    ]

    public static let composerLine = "明天的日程帮我排一下"
    public static let composerLines = "周五去大阪见田中，九点半的新干线。帮我把下午空出来，订一家离车站近的店，四个人，晚上七点。对了，田中不吃生的，还有把票的截图也存一份"
    public static let spokenWords = "明天下午三点提醒我给田中打电话"

    @MainActor
    public static var composerAttachments: [ChatAttachment] {
        let photo = DemoPhoto.data(.camera).map { ChatAttachment(id: "demo-composer-photo", name: "IMG_4210.jpg", content: .image(data: $0, mimeType: "image/jpeg")) }
        let place = SharedPlace(latitude: 35.73157, longitude: 139.71088, accuracy: 30, address: "东京都丰岛区南池袋 1 丁目")
        return [
            photo,
            ChatAttachment(id: "demo-composer-place", name: "东京都丰岛区", content: .place(place)),
            ChatAttachment(id: "demo-composer-file", name: "大阪行程.txt", content: .file(ChatFileOnDisk(path: "/demo/大阪行程.txt", count: 41))),
        ].compactMap { $0 }
    }

    public static func sendingPhoto(offline: Bool) -> DemoChatState {
        var state = DemoChatFixtures.offline()
        state.connection = offline ? .offline : .online
        state.photoUpload = DemoPhotoUpload(text: "这是什么", threadId: osakaThreadId, received: 1_258_291, total: 2_516_582, paused: offline)
        return state
    }

    public static func offline() -> DemoChatState {
        let start = todayAt(14, 48)
        var state = osaka(
            messages: [
                message("m1", 1, role: "owner", at: start),
                message("m2", 2, role: "agent", at: start.addingTimeInterval(13)),
            ],
            runs: [],
            texts: ["text:m1": question, "text:m2": answerOffline]
        )
        state.connection = .offline
        return state
    }

    public static func answering() -> DemoChatState {
        let start = now.addingTimeInterval(-6)
        var state = osaka(
            messages: [message("m1", 1, role: "owner", at: start)],
            runs: [.step("run:0b", for: "m1", "正在查路线", icon: "train", since: start)],
            texts: ["text:m1": question]
        )
        state.executions["run:0b"] = [
            ExecutionRecord(id: "run:0b-0", sequence: 1, itemId: "route", kind: .tool, phase: .started, name: "route", occurredAt: start, activity: "正在查路线", activityIcon: "train"),
        ]
        let chunk: ExecutionText = decode(["threadId": osakaThreadId, "runId": "run:0b", "itemId": "answer", "offset": 0, "text": answerStreaming] as [String: Any])
        var reply = StreamingReply(runId: "run:0b")
        reply.apply(chunk)
        state.streaming[osakaThreadId] = [reply]
        return state
    }

    public struct Working: Sendable {
        let tool: String
        let activity: String
        let icon: String
        let motion: String

        public static let searchesTheWeb = Working(tool: "web_search", activity: "正在查周五的新干线", icon: "world-search", motion: "globe.find")
        public static let readsMail = Working(tool: "mail_read", activity: "正在看订票邮件", icon: "mail", motion: "letter.read")
        public static let editsAFile = Working(tool: "edit", activity: "正在改行程表", icon: "file-pencil", motion: "paper.edit")
        public static let doesSomethingNew = Working(tool: "a_tool_added_later", activity: "正在办一件新本事", icon: "world-search", motion: "rocket.launch")
        public static let round = [searchesTheWeb, readsMail, editsAFile, doesSomethingNew]
    }

    private static let workingRunId = "run:0e"

    private static func records(_ step: Working, at start: Date) -> [ExecutionRecord] {
        [ExecutionRecord(id: "\(workingRunId)-0", sequence: 1, itemId: step.tool, kind: .tool, phase: .started, name: step.tool, occurredAt: start, activity: step.activity, activityIcon: step.icon, motion: step.motion)]
    }

    public static func working(_ step: Working) -> DemoChatState {
        let start = now.addingTimeInterval(-6)
        var state = osaka(
            messages: [message("m1", 1, role: "owner", at: start)],
            runs: [.step(workingRunId, for: "m1", step.activity, icon: step.icon, since: start)],
            texts: ["text:m1": question]
        )
        state.executions[workingRunId] = records(step, at: start)
        return state
    }

    @MainActor
    public static func goOn(with step: Working?, in store: ChatStore) {
        guard let step else {
            show(DemoRun(runId: workingRunId, question: "m1", status: "cancelled", line: .stopped), in: store)
            return
        }
        show(.step(workingRunId, for: "m1", step.activity, icon: step.icon, since: now), in: store)
        store.executions[workingRunId] = records(step, at: now)
    }

    public static func preparing() -> DemoChatState {
        beforeAnswering(.preparing)
    }

    public static func opening() -> DemoChatState {
        beforeAnswering(.step, about: "我先搜一下周五早上的新干线，再给你排时间。", icon: "train")
    }

    public static func askingAgain() -> DemoChatState {
        beforeAnswering(.preparing, about: "查周五早上的新干线", icon: "train", ago: 15)
    }

    public static func stalled() -> DemoChatState {
        beforeAnswering(.stalled, about: "模型一直没回应，换了一条路再问", ago: 15)
    }

    private static func beforeAnswering(_ activity: ProcessLine.Doing.Activity, about: String? = nil, icon: String = "", ago: TimeInterval = 4) -> DemoChatState {
        let start = now.addingTimeInterval(-ago)
        var state = osaka(
            messages: [message("m1", 1, role: "owner", at: start)],
            runs: [.working("run:0d", for: "m1", activity, about: about, icon: icon, since: start.addingTimeInterval(activity == .thinking ? 2 : 1))],
            texts: ["text:m1": question]
        )
        state.executions["run:0d"] = [
            ExecutionRecord(id: "run:0d-0", sequence: 1, itemId: "run:0d-0", kind: .status, phase: .started, name: "primary", occurredAt: start),
            ExecutionRecord(id: "run:0d-1", sequence: 2, itemId: "run:0d-1", kind: .status, phase: .updated, name: "runtime.turn_started", occurredAt: start.addingTimeInterval(1)),
        ]
        return state
    }

    public static func thinking(about: String? = nil) -> DemoChatState {
        var state = beforeAnswering(.thinking, about: about)
        let start = now.addingTimeInterval(-4)
        state.executions["run:0d", default: []].append(
            ExecutionRecord(id: "run:0d-2:thinking", sequence: 3, itemId: "thinking", kind: .status, phase: .updated, name: "runtime.thinking.started", occurredAt: start.addingTimeInterval(2))
        )
        return state
    }

    public static func writingFile() -> DemoChatState {
        let start = now.addingTimeInterval(-83)
        var state = osaka(
            messages: [message("m1", 1, role: "owner", at: start)],
            runs: [.step("run:0c", for: "m1", "写 大阪周末行程.html", icon: "file-pencil", since: start)],
            texts: ["text:m1": question]
        )
        state.executions["run:0c"] = [
            ExecutionRecord(id: "run:0c-0", sequence: 1, itemId: "memory", kind: .tool, phase: .started, name: "recall", occurredAt: start, activity: "翻看你去大阪时记下的偏好", activityIcon: "history"),
            ExecutionRecord(id: "run:0c-1", sequence: 2, itemId: "memory", kind: .tool, phase: .completed, name: "recall", occurredAt: start.addingTimeInterval(9)),
            ExecutionRecord(id: "live:plan:call", sequence: 2, itemId: "plan", kind: .tool, phase: .updated, name: "write", occurredAt: start.addingTimeInterval(20), activity: "写 大阪周末行程.html", activityIcon: "file-pencil", input: #"{"path": "trips/大阪周末行程.html"}"#),
            ExecutionRecord(id: "live:plan:writing", sequence: 2, itemId: "plan", kind: .status, phase: .updated, name: ProcessStep.writingRecordName, text: "12800", occurredAt: start.addingTimeInterval(80)),
        ]
        var plan = WrittenText(runId: "run:0c")
        plan.apply(offset: 0, writtenPlan)
        state.written["plan"] = plan
        return state
    }

    public static func bookingOnYourMac() -> DemoChatState {
        working(
            "登上你的 smart-ex 账号",
            tool: ProcessStep.browserToolName,
            icon: "world",
            input: #"{"action": "open", "show": true, "url": "https://smart-ex.jp/"}"#,
            place: .ownerMac
        )
    }

    public static func ordinaryStep() -> DemoChatState {
        working("查周五早上的新干线", tool: "web_search", icon: "train", input: #"{"query": "新干线"}"#, place: nil)
    }

    private static func working(_ activity: String, tool: String, icon: String, input: String, place: BrowserPlace?) -> DemoChatState {
        let start = now.addingTimeInterval(-72)
        var state = osaka(
            messages: [message("m1", 1, role: "owner", at: start)],
            runs: [.step("run:0e", for: "m1", place == .ownerMac ? L.format("process.onOwnerMac", activity) : activity, icon: icon, since: start)],
            texts: ["text:m1": question]
        )
        state.executions["run:0e"] = [
            ExecutionRecord(id: "run:0e-0", sequence: 1, itemId: "step", kind: .tool, phase: .started, name: tool, occurredAt: start, activity: activity, activityIcon: icon, input: input),
        ] + [place].compactMap { $0 }.map {
            ExecutionRecord(id: "run:0e-1", sequence: 2, itemId: "step", kind: .status, phase: .updated, name: $0.recordName, occurredAt: start)
        }
        return state
    }

    static let writtenPlan = """
    <html><body><h1>大阪周末行程 · 12/13 – 12/14</h1>
    <p>关西机场进出，住难波，两天都走路加地铁。</p>
    <h2>周六 · 难波和道顿堀</h2>
    <p>上午黑门市场吃早饭，下午心斋桥，傍晚道顿堀看招牌。</p>
    <h2>周日 · 大阪城</h2>
    <p>大阪城公园早上人少
    """

    public static func answeringOffline() -> DemoChatState {
        var state = answering()
        state.connection = .offline
        return state
    }

    public static func longConversation() -> DemoChatState {
        let start = todayAt(9, 0)
        var messages: [[String: Any]] = []
        var texts: [String: String] = [:]
        var runs: [DemoRun] = []
        var state = DemoChatState()
        for index in 0..<16 {
            let runId = "run:\(String(format: "%02x", index + 16))"
            let at = start.addingTimeInterval(Double(index * 600))
            messages.append(message("q\(index)", index * 2 + 1, role: "owner", at: at))
            messages.append(message("a\(index)", index * 2 + 2, role: "agent", runId: runId, at: at.addingTimeInterval(13)))
            texts["text:q\(index)"] = index == 0 ? question : "再帮我确认一下第 \(index) 件事"
            texts["text:a\(index)"] = answer
            runs.append(.done(runId, for: "q\(index)"))
            state.executions[runId] = steps(runId: runId, start: at)
        }
        let base = osaka(messages: messages, runs: runs, texts: texts)
        state.threads = base.threads
        state.details = base.details
        state.texts = base.texts
        return state
    }

    public enum ScrollLoad: String, CaseIterable, Sendable {
        case realistic
        case plain
        case long
        case table
        case code
    }

    static let longAnswer = """
    ## 周五的安排

    先说结论：**8:50 出门**，坐 9:30 的新干线。下面是我这样排的理由，你看哪里要改。

    会面定在 14:00，地点在新大阪站北口旁边的咖啡馆，田中上次说他会提前十分钟到。你从家走到品川站平时要 18 分钟，早高峰进站和买便当再留 15 分钟，所以 8:50 出门比较稳。

    - 9:30 品川发，12:03 到新大阪，车上可以把 `报价单 v3` 再过一遍
    - 12:10 到 13:20 在站里吃午饭，我查了 [新大阪站美食街](https://www.shin-osaka.jp/gourmet) 的营业时间
    - 13:40 往北口走，步行 6 分钟

    > 田中邮件里提到想顺便聊一下明年的合作，你可能要准备一两句。

    回程我先没订。如果谈得顺利想多留一会儿，18:00 以后每 10 分钟都有一班，指定席现在都还有空位。要我现在就订 17:00 那班吗？
    """

    static let plainAnswer = String(repeating: "会面定在 14:00，新大阪站附近。坐 9:30 的新干线，12:03 到，留出吃午饭的时间。你平时从家走到车站约 18 分钟，建议 8:50 出门。", count: 3)

    public static func scrollLoad(_ load: ScrollLoad, turns: Int = 60) -> DemoChatState {
        let start = todayAt(9, 0, daysAgo: 3)
        let answers = [answer, answerFormatted, longAnswer, richAnswer, longAnswer]
        let questions = [question, "那回程呢？", "顺便帮我看一下当天大阪的天气，要不要带伞，还有傍晚会不会降温很多", richQuestion, "好的"]
        var messages: [[String: Any]] = []
        var texts: [String: String] = [:]
        var runs: [DemoRun] = []
        var state = DemoChatState()
        for index in 0..<turns {
            let runId = "run:\(String(format: "%04x", index + 256))"
            let at = start.addingTimeInterval(Double(index * 600))
            messages.append(message("q\(index)", index * 2 + 1, role: "owner", at: at))
            messages.append(message("a\(index)", index * 2 + 2, role: "agent", runId: runId, at: at.addingTimeInterval(13)))
            texts["text:q\(index)"] = questions[index % questions.count]
            texts["text:a\(index)"] = switch load {
            case .realistic: answers[index % answers.count]
            case .plain: plainAnswer
            case .long: longAnswer
            case .table: answerFormatted
            case .code: richAnswer
            }
            runs.append(.done(runId, for: "q\(index)"))
            state.executions[runId] = steps(runId: runId, start: at)
        }
        let base = osaka(messages: messages, runs: runs, texts: texts)
        state.threads = base.threads
        state.details = base.details
        state.texts = base.texts
        return state
    }
}

public extension DemoChatFixtures {
    static let backgroundOwnRunningId = "thread-sub-0000000000000000000000000000001a"
    static let backgroundOwnQuietId = "thread-sub-0000000000000000000000000000001b"
    static let backgroundFlightsId = "thread-sub-0000000000000000000000000000000b"

    static func backgroundWorkReadingBack() -> DemoChatState {
        var state = longConversation()
        state.backgroundWork = backgroundWork().backgroundWork
        return state
    }

    static func backgroundWork(empty: Bool = false) -> DemoChatState {
        var state = answered()
        guard !empty else {
            state.backgroundWork = BackgroundWork(matters: [])
            return state
        }
        let morning = todayAt(10, 0)
        typealias Sub = BackgroundWork.Subthread
        let flights = Sub(
            subthreadId: backgroundFlightsId,
            status: .open,
            activity: .running,
            openedAt: morning,
            updatedAt: todayAt(14, 40),
            progress: "三班都查到了，正在比价格和到达时间，下午给你结果。",
            progressAt: todayAt(14, 35),
            runCount: 2,
            spentMicros: 70_000,
            budgetMicros: 300_000,
            title: "订去大阪的机票",
            runs: [
                .init(runId: "run:sub-1", status: "completed", startedAt: todayAt(10, 5), updatedAt: todayAt(10, 9)),
                .init(runId: "run:sub-2", status: "running", startedAt: todayAt(14, 30), updatedAt: todayAt(14, 40)),
            ],
            exchanges: [
                .init(direction: .toSubthread, kind: .brief, text: "订 12 月 3 日早上去大阪的机票，经济舱，靠窗，预算 300 美元以内。", at: todayAt(10, 0)),
                .init(direction: .toMain, kind: .question, text: "关西机场和伊丹机场都可以吗？伊丹离酒店更近，但便宜的班次少。", at: todayAt(10, 8)),
                .init(direction: .toSubthread, kind: .message, text: "都可以，优先伊丹。", at: todayAt(10, 20)),
                .init(direction: .toMain, kind: .progress, text: "三班都查到了，正在比价格和到达时间。", at: todayAt(14, 35)),
            ],
            tasks: [
                .init(number: 1, status: .completed, subject: "查 12 月 3 日早上的航班"),
                .init(number: 2, status: .inProgress, subject: "比价格和到达时间", activeForm: "正在比三班的价格"),
                .init(number: 3, status: .pending, subject: "订票并发确认"),
            ],
            parentSubthreadId: nil,
            layer: 2,
            waitingApproval: true
        )
        let fares = Sub(
            subthreadId: "thread-sub-0000000000000000000000000000000e",
            status: .open,
            activity: .running,
            openedAt: todayAt(14, 30),
            updatedAt: todayAt(14, 38),
            spentMicros: 30_000,
            budgetMicros: 300_000,
            title: "比三家航空公司的价格",
            tasks: [
                .init(number: 1, status: .completed, subject: "查全日空"),
                .init(number: 2, status: .completed, subject: "查日航"),
                .init(number: 3, status: .inProgress, subject: "查乐桃", activeForm: "在登录乐桃查会员价"),
            ],
            parentSubthreadId: backgroundFlightsId,
            layer: 3,
            waitingApproval: true
        )
        let baggage = Sub(
            subthreadId: "thread-sub-0000000000000000000000000000000f",
            status: .open,
            activity: .running,
            openedAt: todayAt(14, 33),
            updatedAt: todayAt(14, 36),
            spentMicros: 5_000,
            budgetMicros: 300_000,
            title: "查行李额",
            tasks: [
                .init(number: 1, status: .inProgress, subject: "查行李额", activeForm: "在查三家的托运行李额"),
            ],
            parentSubthreadId: "thread-sub-0000000000000000000000000000000e",
            layer: 4,
            waitingApproval: false,
            doing: .init(text: "在查三家的托运行李额", icon: "plane")
        )
        let hotel = Sub(
            subthreadId: "thread-sub-0000000000000000000000000000000c",
            status: .open,
            activity: .overBudget,
            openedAt: morning,
            updatedAt: todayAt(14, 20),
            spentMicros: 310_000,
            budgetMicros: 300_000,
            title: "订梅田附近的酒店"
        )
        let invoices = Sub(
            subthreadId: "thread-sub-0000000000000000000000000000000d",
            status: .open,
            activity: .waitingResult,
            openedAt: todayAt(9, 0),
            updatedAt: todayAt(13, 10),
            spentMicros: 4_000,
            budgetMicros: 200_000,
            title: "整理 11 月发票",
            tasks: [
                .init(number: 1, status: .completed, subject: "找出邮件里的发票"),
                .init(number: 2, status: .inProgress, subject: "等会计系统导出", activeForm: "在等会计系统导出"),
            ]
        )
        state.backgroundWork = BackgroundWork(matters: [
            .init(matter: "12 月 3 日大阪出差", subthreads: [flights, fares, baggage, hotel]),
            .init(matter: "报销", subthreads: [invoices]),
        ])
        let early = todayAt(10, 5)
        state.executions["run:sub-1"] = [
            ExecutionRecord(id: "s1a", sequence: 1, itemId: "search", kind: .tool, phase: .completed, name: "search", occurredAt: early, activity: "查了航班", activityIcon: "plane"),
        ]
        let late = todayAt(14, 30)
        state.executions["run:sub-2"] = [
            ExecutionRecord(id: "s2a", sequence: 1, itemId: "web", kind: .tool, phase: .completed, name: "web", occurredAt: late, activity: "看了三家航空公司的网页", activityIcon: "world-search"),
            ExecutionRecord(id: "s2b", sequence: 2, itemId: "table", kind: .tool, phase: .completed, name: "table", occurredAt: late.addingTimeInterval(240), activity: "列了价格对比表", activityIcon: "table"),
            ExecutionRecord(id: "s2c", sequence: 3, itemId: "calc", kind: .tool, phase: .started, name: "calc", occurredAt: late.addingTimeInterval(540), activity: "在算到酒店的时间", activityIcon: "calculator"),
        ]
        return state
    }

    enum Jobs: Equatable, Sendable {
        case waiting, working, queued, failed, finished, several
    }

    enum Words: Equatable, Sendable {
        case joined, separate, held, justDone
    }

    static let gameRunId = "run:own:game"
    static let wordsRunId = "run:own:words"

    static func words(_ scene: Words) -> DemoChatState {
        let asked = todayAt(12, 26)
        let said = todayAt(12, 28)
        let mail = scene == .held
        var game: DemoRun = switch scene {
        case .joined: .step(gameRunId, for: "game", "在改配色和声音", icon: "pencil", since: now.addingTimeInterval(-14))
        case .separate: .step(gameRunId, for: "game", "在写游戏页面", icon: "pencil", since: now.addingTimeInterval(-130)).aside
        case .held: .step(gameRunId, for: "game", "正在发出邮件", icon: "mail", since: now.addingTimeInterval(-3))
        case .justDone: .done(gameRunId, for: "game")
        }
        game = game.received(at: asked)
        var words: DemoRun = switch scene {
        case .joined: DemoRun(runId: wordsRunId, question: "words", status: "cancelled", line: .done)
        case .separate: .done(wordsRunId, for: "words")
        case .held: .queued(wordsRunId, for: "words")
        case .justDone: .step(wordsRunId, for: "words", "在加计分", icon: "pencil", since: now.addingTimeInterval(-5))
        }
        words = words.received(at: said)
        let kind: RoundProgress.Receipt.Kind = switch scene {
        case .joined: .joined
        case .separate: .separate
        case .held: .waitingForStep
        case .justDone: .jobDone
        }
        words.receipt = RoundProgress.Receipt(
            kind: kind,
            jobRunId: gameRunId,
            jobMessageId: "game",
            heardAt: scene == .joined ? said : nil
        )
        let wordsSaid = switch scene {
        case .joined: "泡泡要粉色和黄色，戳破要有声音"
        case .separate: "明天东京几度？"
        case .held: "改成周六"
        case .justDone: "加一个计分"
        }
        var texts = [
            "text:game": mail ? "给田中发邮件，说周五见" : "做一个戳泡泡的小游戏，给宝宝玩",
            "text:words": wordsSaid,
        ]
        var messages = [message("game", 1, role: "owner", runId: gameRunId, at: asked)]
        if scene == .justDone {
            messages.append(message("game-answer", 2, role: "agent", runId: gameRunId, at: said))
            texts["text:game-answer"] = "做好了，点开就能玩。"
        }
        messages.append(message("words", messages.count + 1, role: "owner", runId: wordsRunId, at: said))
        if scene == .separate {
            messages.append(message("words-answer", messages.count + 1, role: "agent", runId: wordsRunId, at: said.addingTimeInterval(5)))
            texts["text:words-answer"] = "明天东京 4 到 11 度，晴。"
        }
        var state = osaka(messages: messages, runs: [game, words], texts: texts)
        state.executions[gameRunId] = [
            ExecutionRecord(id: "game-1", sequence: 1, itemId: "page", kind: .tool, phase: .started, name: "write", occurredAt: asked.addingTimeInterval(20), activity: mail ? "正在发出邮件" : "写游戏页面", activityIcon: mail ? "mail" : "pencil"),
        ]
        state.backgroundWork = BackgroundWork(matters: [], rounds: [game].filter(\.inBackground).compactMap { run in
            let summary = run.summary()
            return summary.progress.map { BackgroundWork.Round(runId: run.runId, threadId: osakaThreadId, revision: summary.revision, status: summary.status, title: nil, progress: $0) }
        })
        return state
    }

    enum TwoQuestions: Equatable, Sendable {
        case bothOnScreen, bothAnswered, firstOutOfSight, secondAnsweredFirst
    }

    static let whereRunId = "run:own:where"

    static func twoQuestions(_ scene: TwoQuestions) -> DemoChatState {
        let asked = todayAt(8, 21)
        let answering = DemoRun.working(whereRunId, for: "where", .answering, since: now.addingTimeInterval(-6)).received(at: asked)
        let answered = scene == .secondAnsweredFirst || scene == .bothAnswered
        var first = answered ? DemoRun.done(whereRunId, for: "where").received(at: asked) : answering
        first.answer = RoundProgress.Answer(below: scene == .secondAnsweredFirst, startedAt: asked.addingTimeInterval(4))
        var messages = [
            message("where", 1, role: "owner", runId: whereRunId, at: asked),
            message("health", 2, role: "owner", runId: "run:own:health", at: asked.addingTimeInterval(12)),
            message("health-answer", 3, role: "agent", runId: "run:own:health", at: asked.addingTimeInterval(30)),
        ]
        let health = "昨晚睡了 7 小时 12 分，比前三天多 40 分钟；静息心率 52，回到平时水平。今天可以正常运动。"
        var texts = [
            "text:where": "我在哪里？",
            "text:health": "今天我恢复得咋样？",
            "text:health-answer": scene == .firstOutOfSight ? health + "\n\n" + liveAnswer : health,
        ]
        if answered {
            var answer = message("where-answer", 4, role: "agent", runId: whereRunId, at: asked.addingTimeInterval(50))
            answer["answersBelow"] = scene == .secondAnsweredFirst
            messages.append(answer)
            texts["text:where-answer"] = whereAnswer
        }
        return osaka(messages: messages, runs: [first, .done("run:own:health", for: "health").received(at: asked.addingTimeInterval(12))], texts: texts)
    }

    static let whereAnswer = "你在新宿站南口附近，离你家约 6 公里。"

    @MainActor
    static func finishTheFirstAnswer(_ store: ChatStore) {
        guard let detail = store.details[osakaThreadId] else { return }
        var answer: ThreadMessage = decode(message("where-answer", 4, role: "agent", runId: whereRunId, at: todayAt(8, 22)))
        answer.answersBelow = false
        store.texts["text:where-answer"] = whereAnswer
        store.details[osakaThreadId] = ThreadDetail(thread: detail.thread, messages: detail.messages + [answer], runs: detail.runs.map { run in
            run.runId == whereRunId ? DemoRun.done(whereRunId, for: "where").summary(revision: run.revision + 1) : run
        }, nextSequence: nil)
    }

    static let sitesRunId = "run:own:sites"
    static let sitesQuestion = "用我登录着的浏览器，依次打开 jal、uniqlo、jreast、yodobashi、trip.com，看哪些能进"
    static let sitesResult = "五个试完了。能进：JAL、JR 东日本、trip.com。进不去：Uniqlo（拒绝访问）、yodobashi（两次都没回应）。"

    static func jobs(_ scene: Jobs) -> DemoChatState {
        let asked = todayAt(14, 22)
        let later = todayAt(14, 48)
        let step = now.addingTimeInterval(-88)
        let sites: DemoRun = switch scene {
        case .waiting, .several: .waiting(sitesRunId, for: "sites").aside
        case .working: .step(sitesRunId, for: "sites", "打开 yodobashi.com", icon: "world-search", since: step, again: true).aside
        case .queued: .step(sitesRunId, for: "sites", "打开 yodobashi.com", icon: "world-search", since: step)
        case .failed: .failed(sitesRunId, for: "sites", reasonCode: "PI_MODEL_UNAVAILABLE")
        case .finished: .done(sitesRunId, for: "sites")
        }
        var messages = [message("sites", 1, role: "owner", runId: sitesRunId, at: asked)]
        var runs = [sites]
        var texts = ["text:sites": sitesQuestion]
        if scene == .several {
            messages.append(message("hotel", 2, role: "owner", runId: "run:own:hotel", at: asked.addingTimeInterval(60)))
            messages.append(message("photos", 3, role: "owner", runId: "run:own:photos", at: asked.addingTimeInterval(120)))
            runs.append(DemoRun.step("run:own:hotel", for: "hotel", "正在比 6 家的价格", icon: "map-pin", since: step).aside.received(at: asked.addingTimeInterval(60)))
            runs.append(DemoRun.queued("run:own:photos", for: "photos").aside.received(at: asked.addingTimeInterval(120)))
            texts["text:hotel"] = "找 28 日晚上羽田附近 2 万日元以内的酒店"
            texts["text:photos"] = "把这周的照片按地点整理好"
        }
        messages.append(message("mail", messages.count + 1, role: "owner", runId: "run:own:mail", at: later))
        texts["text:mail"] = "有什么新邮件吗？"
        if scene == .queued {
            runs.append(.queued("run:own:mail", for: "mail"))
        } else {
            messages.append(message("mail-answer", messages.count + 1, role: "agent", runId: "run:own:mail", at: later.addingTimeInterval(4)))
            runs.append(.done("run:own:mail", for: "mail"))
            texts["text:mail-answer"] = "有 1 封要看：航空公司把你 28 日的航班改到 9:40 起飞。其余 3 封是广告。"
        }
        if scene == .finished {
            messages.append(message("sites-answer", messages.count + 1, role: "agent", runId: sitesRunId, at: later.addingTimeInterval(90)))
            texts["text:sites-answer"] = sitesResult
        }
        var state = osaka(messages: messages, runs: runs, texts: texts)
        state.executions[sitesRunId] = [
            ExecutionRecord(id: "sites-1", sequence: 1, itemId: "jal", kind: .tool, phase: .started, name: ProcessStep.browserToolName, occurredAt: asked, activity: "打开 jal.co.jp", activityIcon: "world-search", input: #"{"action": "open", "url": "https://www.jal.co.jp/"}"#),
            ExecutionRecord(id: "sites-2", sequence: 2, itemId: "jal", kind: .status, phase: .updated, name: BrowserPlace.ownerMac.recordName, occurredAt: asked),
            ExecutionRecord(id: "sites-3", sequence: 3, itemId: "jal", kind: .tool, phase: .completed, name: ProcessStep.browserToolName, occurredAt: asked.addingTimeInterval(9)),
        ]
        state.backgroundWork = BackgroundWork(matters: [], rounds: runs.filter { $0.inBackground }.compactMap { run in
            let summary = run.summary()
            return summary.progress.map { BackgroundWork.Round(runId: run.runId, threadId: osakaThreadId, revision: summary.revision, status: summary.status, title: nil, progress: $0) }
        })
        return state
    }

    static func day(jobs: Int, finished: Bool) -> DemoChatState {
        typealias Sub = BackgroundWork.Subthread
        func job(_ id: String, _ step: String, icon: String, number: Int, of count: Int, spent: Int) -> Sub {
            let steps = (1 ... count).map { index -> BackgroundWork.TaskItem in
                let status: BackgroundWork.TaskItem.Status = index < number ? .completed : index == number ? .inProgress : .pending
                return BackgroundWork.TaskItem(number: index, status: status, subject: step)
            }
            return Sub(
                subthreadId: "thread-sub-day-\(id)",
                status: .open,
                activity: .running,
                openedAt: todayAt(14, 20),
                updatedAt: todayAt(14, 40),
                spentMicros: spent,
                budgetMicros: 300_000,
                tasks: steps,
                layer: 2,
                doing: .init(text: step, icon: icon)
            )
        }
        let underWay = [
            BackgroundWork.Matter(matter: "找羽田附近的酒店", subthreads: [job("hotel", "在比 6 家的价格", icon: "map-pin", number: 2, of: 3, spent: 40_000)]),
            BackgroundWork.Matter(matter: "整理上周的照片", subthreads: [job("photos", "在按地点分开", icon: "photo", number: 1, of: 2, spent: 20_000)]),
        ]
        let parcel = BackgroundWork.Matter(matter: "查快递到哪了", subthreads: [Sub(
            subthreadId: "thread-sub-day-parcel",
            status: .returned,
            activity: .finished,
            openedAt: todayAt(11, 30),
            updatedAt: todayAt(11, 32),
            spentMicros: 10_000,
            budgetMicros: 300_000,
            exchanges: [.init(direction: .toMain, kind: .result, text: "明天上午送到", at: todayAt(11, 32))],
            layer: 2
        )])
        var state = answered()
        state.backgroundWork = BackgroundWork(matters: Array(underWay.prefix(jobs)) + (finished ? [parcel] : []))
        return state
    }

    static func ownBackgroundWork() -> DemoChatState {
        var state = answered()
        typealias Sub = BackgroundWork.Subthread
        let flight = Sub(
            subthreadId: backgroundOwnRunningId,
            status: .open,
            activity: .running,
            openedAt: todayAt(14, 20),
            updatedAt: todayAt(14, 40),
            spentMicros: 40_000,
            budgetMicros: 1_000_000,
            title: "看航班改了影响什么",
            tasks: [
                .init(number: 1, status: .completed, subject: "查酒店几点关前台"),
                .init(number: 2, status: .inProgress, subject: "写给酒店的信", activeForm: "正在写给酒店的信"),
            ],
            layer: 2,
            startedBy: .himawari,
            own: .init(basis: "航空公司来信说航班改到 21:40 到")
        )
        let quiet = Sub(
            subthreadId: backgroundOwnQuietId,
            status: .returned,
            activity: .finished,
            openedAt: todayAt(9, 0),
            updatedAt: todayAt(9, 20),
            spentMicros: 30_000,
            budgetMicros: 1_000_000,
            title: "看停电通知影响什么",
            tasks: [.init(number: 1, status: .completed, subject: "对照当天的安排")],
            layer: 2,
            startedBy: .himawari,
            own: .init(basis: "物业来信说周二上午停电", told: false, reason: "周二上午你在公司，家里没有要用电的事，没影响。")
        )
        let told = Sub(
            subthreadId: "thread-sub-0000000000000000000000000000001c",
            status: .returned,
            activity: .finished,
            openedAt: todayAt(8, 0),
            updatedAt: todayAt(8, 30),
            spentMicros: 50_000,
            budgetMicros: 1_000_000,
            title: "看签证材料还差什么",
            layer: 2,
            startedBy: .himawari,
            own: .init(basis: "使馆来信说预约改到周四", told: true)
        )
        let asked = Sub(
            subthreadId: "thread-sub-0000000000000000000000000000001d",
            status: .returned,
            activity: .finished,
            openedAt: todayAt(7, 0),
            updatedAt: todayAt(7, 30),
            spentMicros: 20_000,
            budgetMicros: 1_000_000,
            title: "比较三家宠物保险",
            layer: 2,
            startedBy: .owner
        )
        state.backgroundWork = BackgroundWork(matters: [
            .init(matter: "冲绳行程", subthreads: [flight]),
            .init(matter: "停电", subthreads: [quiet]),
            .init(matter: "签证", subthreads: [told]),
            .init(matter: "宠物保险", subthreads: [asked]),
        ])
        return state
    }

    static let splitRunId = "run:split"
    static let plainRunId = "run:plain"
    static let untitledRunId = "run:untitled"
    static let splitFollowUpRunId = "run:inbox:split"

    private static func timed(runId: String, start: Date, _ items: [(item: String, name: String, activity: String, icon: String, seconds: Int)]) -> [ExecutionRecord] {
        var records: [ExecutionRecord] = []
        var at = start
        for (index, step) in items.enumerated() {
            records.append(ExecutionRecord(id: "\(runId)-\(index)-a", sequence: index * 2 + 1, itemId: step.item, kind: .tool, phase: .started, name: step.name, occurredAt: at, activity: step.activity, activityIcon: step.icon))
            at = at.addingTimeInterval(Double(step.seconds))
            records.append(ExecutionRecord(id: "\(runId)-\(index)-b", sequence: index * 2 + 2, itemId: step.item, kind: .tool, phase: .completed, name: step.name, occurredAt: at, activity: "", activityIcon: ""))
        }
        return records
    }

    static let onlineRoundRunId = "run:online"
    static let onlineComputerId = "thread-sub-0000000000000000000000000000000e"
    static let onlineBlockedId = "thread-sub-0000000000000000000000000000000f"

    static func onlineComputer() -> DemoChatState {
        var state = backgroundWork()
        let asked = todayAt(10, 0)
        let back = todayAt(10, 6)
        state.executions[onlineRoundRunId] = timed(runId: onlineRoundRunId, start: asked, [
            ("open-online", "online_computer", "去网上下载房租数据画图", "world", 1),
        ]) + [
            ExecutionRecord(id: "app-a", sequence: 11, itemId: "app", kind: .tool, phase: .started, name: ProcessStep.appToolName, occurredAt: asked.addingTimeInterval(2), activity: "看仓库里的新问题", activityIcon: "world", input: #"{"action":"call","app":"github","tool":"list_issues"}"#),
            ExecutionRecord(id: "app-b", sequence: 12, itemId: "app", kind: .tool, phase: .completed, name: ProcessStep.appToolName, occurredAt: asked.addingTimeInterval(4), activity: "", activityIcon: ""),
        ]
        typealias Sub = BackgroundWork.Subthread
        func computer(_ id: String, title: String, brief: String, said: String) -> Sub {
            Sub(
                subthreadId: id,
                status: .returned,
                activity: .finished,
                openedAt: asked.addingTimeInterval(8),
                updatedAt: back,
                runCount: 1,
                spentMicros: 60_000,
                budgetMicros: 300_000,
                title: title,
                runs: [.init(runId: "run:\(id)", status: "completed", startedAt: asked.addingTimeInterval(9), updatedAt: back)],
                exchanges: [
                    .init(direction: .toSubthread, kind: .brief, text: brief, at: asked.addingTimeInterval(8)),
                    .init(direction: .toMain, kind: .result, text: said, at: back),
                ],
                openedByRunId: onlineRoundRunId,
                openedByStepId: "open-online",
                onlineComputer: true
            )
        }
        let chart = computer(onlineComputerId, title: "下载房租画图", brief: "下载东京近几年的房租公开数据，画成折线图，交回图和数据", said: "图和数据都做好了，数据来自政府统计的公开表。")
        let page = computer(onlineBlockedId, title: "查图书馆的书", brief: "按书名查现在能不能借", said: "24 本里有 9 本现在能借。")
        for one in [chart, page] {
            state.executions["run:\(one.subthreadId)"] = timed(runId: "run:\(one.subthreadId)", start: asked.addingTimeInterval(9), [
                ("bash", "bash", "下载并整理数据", "terminal-2", 12),
            ])
        }
        let work = BackgroundWork(matters: [.init(matter: "网上的活", subthreads: [chart, page])])
        state.backgroundWork = work
        state.taskTrees[onlineRoundRunId] = TaskTree(work: work, runs: [
            .init(runId: onlineRoundRunId, startedAt: asked, kind: .owner, causedBy: []),
        ])
        state.onlineComputers[onlineComputerId] = OnlineComputer(
            putAway: true,
            traffic: .init(sites: [.init(host: "pypi.org"), .init(host: "www.e-stat.go.jp")]),
            back: [.init(path: "/srv/work/downloads/东京房租.png", sizeBytes: 182_000), .init(path: "/srv/work/downloads/东京房租.csv", sizeBytes: 4_200)]
        )
        state.onlineComputers[onlineBlockedId] = OnlineComputer(
            putAway: true,
            onlyTheseSites: ["library.example.jp"],
            files: [.init(name: "想读的书.xlsx", sizeBytes: 18_000, because: .agreed)],
            traffic: .init(
                sites: [.init(host: "library.example.jp")],
                blocked: [
                    .init(host: "library.example.jp", method: "POST", path: "/reserve", reason: .leavesSomethingBehind),
                    .init(host: "stats.example.com", reason: .siteNotAllowed),
                ]
            ),
            back: [.init(path: "/srv/work/downloads/能借的书.xlsx", sizeBytes: 9_000)]
        )
        return state
    }

    static func taskRounds() -> DemoChatState {
        var state = backgroundWork()
        let asked = todayAt(9, 50)
        let plainAt = todayAt(14, 48)
        let untitledAt = todayAt(15, 2)
        let back = todayAt(14, 42)
        let base = thread(osakaThreadId, title: "周五去大阪", updated: untitledAt)
        state.details[osakaThreadId] = detail(base, messages: [
            message("t1", 1, role: "owner", runId: splitRunId, at: asked),
            message("t2", 2, role: "agent", runId: splitRunId, at: asked.addingTimeInterval(20)),
            message("t3", 3, role: "agent", runId: splitFollowUpRunId, at: back.addingTimeInterval(15)),
            message("t4", 4, role: "owner", runId: plainRunId, at: plainAt),
            message("t5", 5, role: "agent", runId: plainRunId, at: plainAt.addingTimeInterval(13)),
            message("t6", 6, role: "owner", runId: untitledRunId, at: untitledAt),
        ], runs: [.done(splitRunId, for: "t1"), .done(splitFollowUpRunId, for: "t1"), .done(plainRunId, for: "t4"), .working(untitledRunId, for: "t6", .preparing, since: untitledAt)])
        state.texts.merge([
            "text:t1": "嗯那个就是下个月三号要去大阪出差嘛，你帮我把机票和酒店都看一下，机票要早上的、靠窗，酒店最好在梅田附近，别太贵，然后行李能带多少也顺便查查",
            "text:t2": "好，我分成机票和酒店两件事同时查，查完一起告诉你。",
            "text:t3": "机票查好了：全日空 7:30 那班最合适，伊丹 8:40 到，含 20 公斤托运。酒店还在比。",
            "text:t4": question,
            "text:t5": answer,
            "text:t6": "明天大阪会下雨吗",
        ]) { $1 }
        state.roundSummaries = [
            splitRunId: RoundSummary(runId: splitRunId, title: "查 12 月 3 日去大阪的机票和酒店", subthreadCount: 2),
            plainRunId: RoundSummary(runId: plainRunId, title: "周五几点出门去大阪", subthreadCount: 0),
            untitledRunId: RoundSummary(runId: untitledRunId, title: nil, subthreadCount: 0),
        ]
        state.executions[splitRunId] = timed(runId: splitRunId, start: asked, [
            ("calendar", "calendar", "看了日历", "calendar", 2),
            ("open-flights", "subthread_open", "派出子任务「订去大阪的机票」", "affiliate", 1),
            ("open-hotel", "subthread_open", "派出子任务「订梅田附近的酒店」", "affiliate", 1),
        ])
        state.executions[splitFollowUpRunId] = timed(runId: splitFollowUpRunId, start: back, [
            ("result", "result_board_read", "看了子任务交回的结果", "clipboard-list", 2),
            ("memory", "memory", "用了 1 条记忆", "affiliate", 3),
        ])
        state.executions[plainRunId] = steps(runId: plainRunId, start: plainAt)
        typealias Sub = BackgroundWork.Subthread
        let flights = Sub(
            subthreadId: backgroundFlightsId,
            status: .returned,
            activity: .finished,
            openedAt: asked.addingTimeInterval(8),
            updatedAt: back,
            runCount: 2,
            spentMicros: 70_000,
            budgetMicros: 300_000,
            title: "订去大阪的机票",
            runs: [
                .init(runId: "run:sub-1", status: "completed", startedAt: todayAt(10, 5), updatedAt: todayAt(10, 9)),
                .init(runId: "run:sub-2", status: "completed", startedAt: todayAt(14, 30), updatedAt: back),
            ],
            openedByRunId: splitRunId,
            openedByStepId: "open-flights"
        )
        let hotel = Sub(
            subthreadId: "thread-sub-0000000000000000000000000000000c",
            status: .open,
            activity: .running,
            openedAt: asked.addingTimeInterval(12),
            updatedAt: todayAt(14, 50),
            spentMicros: 40_000,
            budgetMicros: 300_000,
            title: "订梅田附近的酒店",
            runs: [.init(runId: "run:sub-hotel", status: "running", startedAt: todayAt(14, 45), updatedAt: todayAt(14, 50))],
            openedByRunId: splitRunId,
            openedByStepId: "open-hotel"
        )
        state.executions["run:sub-hotel"] = timed(runId: "run:sub-hotel", start: todayAt(14, 46), [
            ("web", "web", "看了三家酒店的网页", "world-search", 8),
        ])
        let work = BackgroundWork(matters: [.init(matter: "12 月 3 日大阪出差", subthreads: [flights, hotel])])
        state.backgroundWork = work
        state.taskTrees[splitRunId] = TaskTree(work: work, runs: [
            .init(runId: splitRunId, startedAt: asked, kind: .owner, causedBy: []),
            .init(runId: splitFollowUpRunId, startedAt: back, kind: .followUp, causedBy: [backgroundFlightsId]),
        ])
        state.taskTrees[plainRunId] = TaskTree(work: BackgroundWork(matters: []), runs: [
            .init(runId: plainRunId, startedAt: plainAt, kind: .owner, causedBy: []),
        ])
        return state
    }
}
#endif


#if DEBUG
public extension DemoChatFixtures {
    static let liveLines = 24
    static let liveAnswer = (1...liveLines).map { "- 第\($0)步：把这一步的时间再核对一遍" }.joined(separator: "\n")
    static let liveSteps = 72
    static let liveInterval: Duration = .milliseconds(120)
    static let slowInterval: Duration = .milliseconds(400)
    static let tokenAnswer = (1...liveLines).map { "第\($0)步：**先确认**这一步要用的时间、地点和人，再把可能出问题的地方逐条写下来，最后核对一遍再往下走。如果其中有一项定不下来，就先记成待定，写明在等谁、等到什么时候。" }.joined(separator: "\n\n")
    static let tokenCharacters = 4
    static let tokenInterval: Duration = .milliseconds(16)
    static let tokenLayoutOnASlowerPhone = tokenInterval * 4
    static let roundEndToReload: Duration = .milliseconds(300)
    static let reloadToText: Duration = .milliseconds(250)

    @MainActor
    static func liveTurn(_ store: ChatStore, said: String, firstWords: Duration = .milliseconds(600), answer: String = liveAnswer, characters: Int? = nil, interval: Duration = liveInterval, finishesLikeTheServer: Bool = false) async {
        guard let detail = store.details[osakaThreadId] else { return }
        let last = detail.messages.last?.sequence ?? 0
        let turn = last + 1
        let runId = "run:live-\(turn)"
        let owner: ThreadMessage = decode(message("live-q\(turn)", turn, role: "owner", at: Date()))
        let question = "live-q\(turn)"
        let run = DemoRun.working(runId, for: question, .preparing, since: Date()).summary()
        store.texts["text:live-q\(turn)"] = said
        store.details[osakaThreadId] = ThreadDetail(thread: detail.thread, messages: detail.messages + [owner], runs: detail.runs + [run], nextSequence: nil)
        try? await Task.sleep(for: firstWords)
        let piece = Array(answer)
        let size = characters ?? max(1, piece.count / liveSteps)
        var from = 0
        var reply = StreamingReply(runId: runId)
        while from < piece.count {
            let to = min(piece.count, from + size)
            let chunk: ExecutionText = decode(["threadId": osakaThreadId, "runId": runId, "itemId": "answer", "offset": String(piece[0..<from]).utf16.count, "text": String(piece[from..<to])] as [String: Any])
            reply.apply(chunk)
            if from == 0 { show(.working(runId, for: question, .answering, since: Date()), in: store) }
            store.streaming[osakaThreadId] = [reply]
            from = to
            try? await Task.sleep(for: interval)
        }
        guard let current = store.details[osakaThreadId] else { return }
        let agent: ThreadMessage = decode(message("live-a\(turn)", turn + 1, role: "agent", runId: runId, at: Date()))
        let done = DemoRun.done(runId, for: question).summary(revision: 2)
        if finishesLikeTheServer {
            let runs = current.runs.filter { $0.runId != runId } + [done]
            store.details[osakaThreadId] = ThreadDetail(thread: current.thread, messages: current.messages, runs: runs, nextSequence: nil)
            try? await Task.sleep(for: roundEndToReload)
            let fetched = ThreadDetail(thread: current.thread, messages: current.messages + [agent], runs: runs, nextSequence: nil)
            await store.take(fetched, in: osakaThreadId, acceptedBefore: []) { refs in
                guard refs.contains(agent.contentRef), store.texts[agent.contentRef] == nil else { return }
                try? await Task.sleep(for: reloadToText)
                store.texts[agent.contentRef] = answer
            }
            return
        }
        store.texts["text:live-a\(turn)"] = answer
        store.details[osakaThreadId] = ThreadDetail(thread: current.thread, messages: current.messages + [agent], runs: current.runs.filter { $0.runId != runId } + [done], nextSequence: nil)
        store.streaming[osakaThreadId] = nil
    }

    enum AnsweringRecord: Sendable {
        case beforeText(Int)
        case afterText(Int)
        case never
    }

    struct Round: Sendable {
        var photo = true
        var renamed = true
        var characters = 8
        var interval: Duration = .milliseconds(40)
        var layoutTakes: Duration = .zero
        var head = 0
        var secondItem = false
        var long = false
        var answering = AnsweringRecord.beforeText(30)
    }

    static let roundAnswer = """
    这是 ESP32-S3 开发板的商品详情页，页面写的是「试用前必看」，价格 ¥30.8（免拼购买）或 ¥32（单独购买）。板子带两个 Type-C 口，上面的模块是 ESP32-S3-N16R8，也就是 16MB Flash 加 8MB PSRAM。

    **两个 USB 口分别干什么**

    - **USB-OTG 口**：直连芯片自带的原生 USB（D+/D-）。
    - 可以把芯片模拟成键盘、鼠标、U 盘。
    - 可以当 USB 主机，接 U 盘、键鼠。
    - 可以用 USB-OTG 方式下载程序。
    - 页面写明：**要短接板上的 OTG 焊盘才能用**。
    - 要从板子对外输出 5V，还得短接 IN-OUT 焊盘。
    - **USB-ISP 口**：板上有 CH340 串口芯片。用来烧录程序、串口收发和打印调试信息，平时写代码接这个口就行。

    **买之前要留意**

    - 两个口别同时接两台电脑供电。
    - 想拿它当蓝牙鼠标，用 USB-ISP 口供电和烧录就够了，不用短接焊盘。
    """

    static let roundKinds: [Round] = [
        Round(),
        Round(answering: .afterText(80)),
        Round(photo: false, characters: 4, interval: .milliseconds(16), answering: .beforeText(0)),
        Round(answering: .afterText(400)),
        Round(layoutTakes: .milliseconds(64), long: true),
        Round(renamed: false, characters: 60, interval: .milliseconds(300), answering: .afterText(10)),
        Round(characters: 6, interval: .milliseconds(24), secondItem: true, answering: .afterText(200)),
        Round(head: 300, answering: .beforeText(100)),
        Round(characters: 4, interval: .milliseconds(16), long: true, answering: .never),
    ]

    @MainActor
    static func rounds(_ store: ChatStore) async {
        for (index, icon) in photoIcons.enumerated() {
            if let picture = DemoPhoto.data(icon) { store.attachmentImages.keep(picture, for: "round-photo-\(index)") }
        }
        var number = 0
        while !Task.isCancelled {
            try? await Task.sleep(for: .seconds(1.5))
            await round(store, number: number, kind: roundKinds[number % roundKinds.count])
            number += 1
        }
    }

    @MainActor
    private static func round(_ store: ChatStore, number: Int, kind: Round) async {
        #if os(iOS)
        AnswerLayoutBench.streamingLayoutTakes = kind.layoutTakes
        RowHeightWatch.shared.note("ROUND \(number) photo=\(kind.photo) renamed=\(kind.renamed) chars=\(kind.characters) head=\(kind.head) second=\(kind.secondItem) answering=\(kind.answering)")
        #endif
        func pause(_ milliseconds: Int) async { try? await Task.sleep(for: .milliseconds(milliseconds)) }
        let photo = MessageAttachment(name: "IMG_\(number).jpg", ref: "round-photo-\(number % photoIcons.count)", bytes: 2_400_000, kind: .image)
        let said = MessageAttachments.compose(text: kind.photo ? "" : "第 \(number) 轮：这是什么？两个口分别干什么用", attachments: kind.photo ? [photo] : [], places: [])
        let own = "round-own-\(number)"
        let listed = kind.renamed ? "round-listed-\(number)" : own
        let outgoing = OutgoingMessage(messageId: own, threadId: osakaThreadId, expectedRevision: 1, text: said, createdAt: Date())
        store.queued = [OutboxItem(message: outgoing, state: .sending, attempts: 0, lastErrorCode: nil)]
        await pause(kind.photo ? 900 : 200)
        store.accepted = [outgoing]
        store.queued = []
        await pause(120)
        guard let detail = store.details[osakaThreadId] else { return }
        let sequence = (detail.messages.last?.sequence ?? 0) + 1
        let runId = "run:round-\(number)"
        let owner: ThreadMessage = decode(message(listed, sequence, role: "owner", runId: runId, at: Date()))
        if !kind.renamed { store.texts[owner.contentRef] = said }
        store.details[osakaThreadId] = ThreadDetail(thread: detail.thread, messages: detail.messages + [owner], runs: detail.runs + [DemoRun.working(runId, for: listed, .preparing, since: Date()).summary()], nextSequence: nil)
        store.accepted = []
        let texts = Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(700))
            store.texts[owner.contentRef] = said
        }
        await pause(300)
        let start = Date()
        store.executions[runId] = [ExecutionRecord(id: "\(runId)-think", sequence: 1, itemId: "think", kind: .tool, phase: .started, name: "look", occurredAt: start, activity: "看图", activityIcon: "camera")]
        show(.step(runId, for: listed, "看图", icon: "camera", since: start), in: store)
        await pause(600)
        store.executions[runId]?.append(ExecutionRecord(id: "\(runId)-think-done", sequence: 2, itemId: "think", kind: .tool, phase: .completed, name: "look", occurredAt: Date(), activity: "", activityIcon: ""))
        show(.working(runId, for: listed, .thinking, since: Date()), in: store)
        await pause(200)
        var reply = StreamingReply(runId: runId)
        func startAnswering() { show(.working(runId, for: listed, .answering, since: Date()), in: store) }
        var late: Task<Void, Never>?
        switch kind.answering {
        case let .beforeText(milliseconds):
            startAnswering()
            await pause(milliseconds)
        case let .afterText(milliseconds):
            late = Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(milliseconds))
                startAnswering()
            }
        case .never:
            break
        }
        func write(_ text: String, item: String, head: Int) async {
            let piece = Array(text)
            var from = 0
            while from < piece.count {
                let to = min(piece.count, from + (from == 0 && head > 0 ? head : kind.characters))
                let chunk: ExecutionText = decode(["threadId": osakaThreadId, "runId": runId, "itemId": item, "offset": String(piece[0..<from]).utf16.count, "text": String(piece[from..<to])] as [String: Any])
                reply.apply(chunk)
                store.streaming[osakaThreadId] = [reply]
                from = to
                try? await Task.sleep(for: kind.interval)
            }
        }
        if kind.secondItem {
            await write("我先看一下这张图里的板子，再查它的说明。", item: "first", head: 0)
            store.executions[runId]?.append(ExecutionRecord(id: "\(runId)-search", sequence: 21, itemId: "search", kind: .tool, phase: .started, name: "search", occurredAt: Date(), activity: "搜 ESP32-S3", activityIcon: "cloud"))
            show(.step(runId, for: listed, "搜 ESP32-S3", icon: "cloud", since: Date()), in: store)
            await pause(900)
            store.executions[runId]?.append(ExecutionRecord(id: "\(runId)-search-done", sequence: 22, itemId: "search", kind: .tool, phase: .completed, name: "search", occurredAt: Date(), activity: "", activityIcon: ""))
            startAnswering()
        }
        await write(kind.long ? tokenAnswer : roundAnswer, item: "answer", head: kind.head)
        await texts.value
        await late?.value
        guard let current = store.details[osakaThreadId] else { return }
        let whole = reply.text
        let agent: ThreadMessage = decode(message("round-answer-\(number)", sequence + 1, role: "agent", runId: runId, at: Date()))
        let done = DemoRun.done(runId, for: listed).summary(revision: 2)
        let runs = current.runs.filter { $0.runId != runId } + [done]
        store.details[osakaThreadId] = ThreadDetail(thread: current.thread, messages: current.messages, runs: runs, nextSequence: nil)
        try? await Task.sleep(for: roundEndToReload)
        let fetched = ThreadDetail(thread: current.thread, messages: current.messages + [agent], runs: runs, nextSequence: nil)
        await store.take(fetched, in: osakaThreadId, acceptedBefore: []) { refs in
            guard refs.contains(agent.contentRef), store.texts[agent.contentRef] == nil else { return }
            try? await Task.sleep(for: reloadToText)
            store.texts[agent.contentRef] = whole
        }
    }

    static let arrivalsInterval: Duration = .seconds(2)
    static let arrivals = 12

    static func arrivalText(_ number: Int) -> String {
        "新消息 \(number)：" + String(repeating: "这是后台送来的一条回答，说明了做法和原因。", count: 6)
    }

    @MainActor
    static func arriveEvery(_ store: ChatStore) async {
        for number in 1...arrivals {
            try? await Task.sleep(for: arrivalsInterval)
            guard let detail = store.details[osakaThreadId] else { return }
            let sequence = (detail.messages.last?.sequence ?? 0) + 1
            let agent: ThreadMessage = decode(message("arrival-\(number)", sequence, role: "agent", at: Date()))
            store.texts["text:arrival-\(number)"] = arrivalText(number)
            store.details[osakaThreadId] = ThreadDetail(thread: detail.thread, messages: detail.messages + [agent], runs: detail.runs, nextSequence: nil)
        }
    }

    @MainActor
    static func sendStep(_ store: ChatStore, step: Int, streamingSteps: Int) {
        guard let detail = store.details[osakaThreadId] else { return }
        let last = detail.messages.last?.sequence ?? 0
        let runId = "run:bench"
        if step == 0 {
            let owner: ThreadMessage = decode(message("bench-q", last + 1, role: "owner", at: Date()))
            let run = DemoRun.working(runId, for: "bench-q", .answering, since: Date()).summary()
            store.texts["text:bench-q"] = question
            store.details[osakaThreadId] = ThreadDetail(thread: detail.thread, messages: detail.messages + [owner], runs: detail.runs + [run], nextSequence: nil)
        } else if step <= streamingSteps {
            let piece = Array(longAnswer)
            let size = max(1, piece.count / streamingSteps)
            let from = (step - 1) * size
            let text = String(piece[from..<min(piece.count, from + size)])
            var reply = store.streaming[osakaThreadId]?.first ?? StreamingReply(runId: runId)
            let offset = String(piece[0..<from]).utf16.count
            let chunk: ExecutionText = decode(["threadId": osakaThreadId, "runId": runId, "itemId": "answer", "offset": offset, "text": text] as [String: Any])
            reply.apply(chunk)
            store.streaming[osakaThreadId] = [reply]
        } else {
            let agent: ThreadMessage = decode(message("bench-a", last + 1, role: "agent", runId: runId, at: Date()))
            let done = DemoRun.done(runId, for: "bench-q").summary(revision: 2)
            store.texts["text:bench-a"] = longAnswer
            store.details[osakaThreadId] = ThreadDetail(thread: detail.thread, messages: detail.messages + [agent], runs: detail.runs.filter { $0.runId != runId } + [done], nextSequence: nil)
            store.streaming[osakaThreadId] = nil
        }
    }
}
#endif
