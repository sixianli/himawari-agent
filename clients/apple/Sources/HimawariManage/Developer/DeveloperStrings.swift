import Foundation

extension M {
    static var developerTitle: String { text("开发者", ja: "デベロッパ", en: "Developer") }
    static func developerPeriod(_ days: Int) -> String {
        days == 1
            ? text("今天", ja: "今日", en: "Today")
            : text("\(days) 天", ja: "\(days) 日", en: "\(days) days")
    }
    static var developerNoData: String { text("没有数据", ja: "データなし", en: "No data") }
    static var developerUnavailable: String { text("读不到开发者数据", ja: "デベロッパ用のデータを読めません", en: "Couldn't read developer data") }
    static func developerPrevious(_ value: String) -> String {
        text("上一段 \(value)", ja: "前の期間 \(value)", en: "Previous \(value)")
    }
    static func developerRate(_ value: Double?) -> String {
        guard let value else { return developerNoData }
        return value.formatted(.percent.precision(.fractionLength(0)))
    }
    static func developerDuration(milliseconds: Int) -> String {
        let seconds = Double(milliseconds) / 1000
        if seconds < 60 {
            return text(
                "\(seconds.formatted(.number.precision(.fractionLength(1)))) 秒",
                ja: "\(seconds.formatted(.number.precision(.fractionLength(1)))) 秒",
                en: "\(seconds.formatted(.number.precision(.fractionLength(1)))) s")
        }
        return statusDuration(seconds)
    }
    static func developerDollars(_ value: Double) -> String {
        value.formatted(.currency(code: "USD").precision(.fractionLength(value < 1 ? 4 : 2)))
    }

    static var developerTasks: String { text("任务", ja: "タスク", en: "Tasks") }
    static var developerTaskCount: String { text("结束的任务", ja: "終わったタスク", en: "Finished tasks") }
    static var developerSuccessRate: String { text("成功率", ja: "成功率", en: "Success rate") }
    static var developerStuck: String { text("卡住的任务", ja: "止まっているタスク", en: "Stuck tasks") }
    static var developerOpen: String { text("还没结束", ja: "まだ終わっていない", en: "Still running") }
    static var developerDurations: String { text("完成用时", ja: "完了までの時間", en: "Time to finish") }
    static func developerDurationsValue(median: Int, p95: Int) -> String {
        let middle = developerDuration(milliseconds: median)
        let slow = developerDuration(milliseconds: p95)
        return text("中位 \(middle)，最慢 5% \(slow)", ja: "中央値 \(middle)、遅い 5% \(slow)", en: "Median \(middle), slowest 5% \(slow)")
    }
    static var developerTruncated: String {
        text("这段时间的任务太多，只算了最早的 50,000 个", ja: "この期間のタスクが多すぎるため、最初の 50,000 件だけを数えました", en: "Too many tasks in this period; only the first 50,000 were counted")
    }
    static var developerTasksFooter: String {
        text(
            "结束的任务：这段时间里开始、已经完成、失败或被取消的任务。成功率：完成 ÷（完成 + 失败），取消的不算。卡住的任务：超过一次运行的时间上限还没结束的。完成用时：从开始到完成。",
            ja: "終わったタスク：この期間に始まり、完了・失敗・取り消しになったタスク。成功率：完了 ÷（完了 + 失敗）。取り消しは数えません。止まっているタスク：1 回の実行の上限時間を過ぎても終わっていないもの。完了までの時間：開始から完了まで。",
            en: "Finished tasks: started in this period and completed, failed or cancelled. Success rate: completed ÷ (completed + failed); cancelled ones don't count. Stuck tasks: still running past the per-run time limit. Time to finish: from start to completion.")
    }
    static var developerChartCompleted: String { text("完成", ja: "完了", en: "Completed") }
    static var developerChartFailed: String { text("失败", ja: "失敗", en: "Failed") }
    static var developerChartCancelled: String { text("取消", ja: "取り消し", en: "Cancelled") }
    static var developerChartDay: String { text("日期", ja: "日付", en: "Day") }
    static var developerChartCount: String { text("个数", ja: "件数", en: "Count") }
    static func developerSource(_ source: String) -> String {
        switch source {
        case "user_message": text("你发起", ja: "あなたから", en: "From you")
        case "schedule": text("定时", ja: "定期", en: "Scheduled")
        case "external_event": text("外部事件", ja: "外部の出来事", en: "External event")
        default: source
        }
    }
    static func developerSourceValue(finished: Int, completed: Int) -> String {
        text("\(finished) 个，完成 \(completed)", ja: "\(finished) 件、完了 \(completed)", en: "\(finished), \(completed) completed")
    }

    static var developerQuality: String { text("任务质量", ja: "タスクの質", en: "Task quality") }
    static var developerCostPerTask: String { text("每完成一个任务的花费", ja: "完了 1 件あたりの費用", en: "Cost per completed task") }
    static var developerToolCallsPerTask: String { text("每个任务调用工具", ja: "1 件あたりのツール呼び出し", en: "Tool calls per task") }
    static func developerCallsValue(median: Int, p95: Int) -> String {
        text("中位 \(median) 次，最多 5% \(p95) 次", ja: "中央値 \(median) 回、多い 5% \(p95) 回", en: "Median \(median), top 5% \(p95)")
    }
    static var developerOwnerStops: String { text("你按停止", ja: "あなたが止めた", en: "Stopped by you") }
    static func developerOfTasks(_ part: Int, _ whole: Int) -> String {
        text("\(part) / \(whole) 个任务", ja: "\(part) / \(whole) 件", en: "\(part) of \(whole) tasks")
    }
    static var developerMemoryUndo: String { text("你撤回的记忆改动", ja: "あなたが取り消した記憶の変更", en: "Memory changes you undid") }
    static func developerOfBatches(_ part: Int, _ whole: Int) -> String {
        text("\(part) / \(whole) 批", ja: "\(part) / \(whole) 回", en: "\(part) of \(whole) batches")
    }
    static var developerQualityFooter: String {
        text(
            "每完成一个任务的花费：这段时间所有模型调用（包括记忆整理等后台调用）的估算费用，除以完成的任务数；有模型没配价格时不算。每个任务调用工具：每个结束的任务调用了几次工具。你按停止：结束的任务里，你在 App 里按了停止的比例。你撤回的记忆改动：Himawari 这段时间改记忆的批次里，被你撤回的比例。批准率在下面“批准”里。后三项从开始记录的那一版之后的任务算起。",
            ja: "完了 1 件あたりの費用：この期間のすべてのモデル呼び出し（記憶の整理などバックグラウンドの呼び出しを含む）の見積もり費用を、完了したタスク数で割ったもの。価格が設定されていないモデルがあるときは出しません。1 件あたりのツール呼び出し：終わったタスクごとのツール呼び出し回数。あなたが止めた：終わったタスクのうち、あなたがアプリで止めた割合。あなたが取り消した記憶の変更：この期間に Himawari が記憶を変えた回のうち、あなたが取り消した割合。承認率は下の「承認」にあります。後の 3 つは記録を始めた版より後のタスクから数えます。",
            en: "Cost per completed task: the estimated cost of every model call in this period, background ones such as memory upkeep included, divided by completed tasks; not shown when a model has no price. Tool calls per task: how many tool calls each finished task made. Stopped by you: the share of finished tasks you stopped in the app. Memory changes you undid: the share of Himawari's memory change batches in this period that you undid. Approval rate is under Approvals below. The last three count tasks from the release that started recording them.")
    }

    static var developerSpeed: String { text("回答速度", ja: "応答の速さ", en: "Response speed") }
    static var developerFirstText: String { text("开始出字", ja: "書き始めまで", en: "Time to first text") }
    static var developerFirstTextCount: String { text("算进去的回答", ja: "数えた応答", en: "Answers counted") }
    static var developerSpeedFooter: String {
        text(
            "开始出字：从服务器收到你发的消息，到回答的第一个字开始出来。只算你发起的任务，中间查资料、用工具的时间也算在内。上一段是上一段时间的中位数。",
            ja: "書き始めまで：あなたのメッセージをサーバーが受け取ってから、答えの最初の文字が出始めるまで。あなたから始まったタスクだけを数え、途中で調べたりツールを使ったりした時間も含みます。前の期間は前の期間の中央値です。",
            en: "Time to first text: from the server receiving your message to the first character of the answer. Only tasks you started count, and time spent looking things up or using tools is included. Previous is the median of the previous period.")
    }

    static var developerTools: String { text("工具调用", ja: "ツールの呼び出し", en: "Tool calls") }
    static func developerToolDetail(failed: Int, notDispatched: Int, unresolved: Int, medianMs: Int?) -> String {
        let time = medianMs.map { developerDuration(milliseconds: $0) } ?? developerNoData
        return text(
            "失败 \(failed) · 没发出 \(notDispatched) · 结果不明 \(unresolved) · 用时中位 \(time)",
            ja: "失敗 \(failed) · 送られず \(notDispatched) · 結果不明 \(unresolved) · 時間の中央値 \(time)",
            en: "\(failed) failed · \(notDispatched) not sent · \(unresolved) unknown · median \(time)")
    }
    static var developerToolsFooter: String {
        text(
            "这段时间里每个工具被调用的次数，按次数排。失败：工具报错。没发出：被拦下或没送出去。结果不明：发出去了但不知道成没成。用时：工具从开始到结束。只记工具名和结果，不记参数和内容。",
            ja: "この期間に各ツールが呼ばれた回数で、多い順に並べます。失敗：ツールがエラーを返した。送られず：止められたか送られなかった。結果不明：送ったが成否がわからない。時間：ツールの開始から終了まで。ツール名と結果だけを記録し、引数や内容は残しません。",
            en: "How often each tool was called in this period, most used first. Failed: the tool returned an error. Not sent: stopped or never sent. Unknown: sent, but whether it worked isn't known. Time: from the tool starting to finishing. Only tool names and outcomes are kept, never arguments or content.")
    }

    static var developerPeople: String { text("用户", ja: "ユーザー", en: "Users") }
    static var developerOwners: String { text("用户数", ja: "ユーザー数", en: "Users") }
    static var developerActiveOwners: String { text("活跃用户", ja: "アクティブなユーザー", en: "Active users") }
    static var developerPeopleFooter: String {
        text(
            "用户数：服务器上登记的人数。活跃用户：这段时间里自己发过至少一条消息的人数。别人只看人数，不看内容。",
            ja: "ユーザー数：サーバーに登録された人数。アクティブなユーザー：この期間に自分でメッセージを 1 件以上送った人数。他の人については人数だけで、内容は見ません。",
            en: "Users: people registered on the server. Active users: people who sent at least one message themselves in this period. For others you see counts only, never content.")
    }

    static var developerApprovals: String { text("先问你", ja: "あなたへの確認", en: "Asked you first") }
    static var developerApprovalCount: String { text("问你的次数", ja: "確認した回数", en: "Times asked") }
    static var developerApprovalRate: String { text("同意率", ja: "承認率", en: "Approval rate") }
    static var developerApprovalResponse: String { text("回应用时中位数", ja: "応答までの中央値", en: "Median time to answer") }
    static func developerApprovalStatus(_ status: String) -> String {
        switch status {
        case "approved": text("同意", ja: "承認", en: "Approved")
        case "denied": text("拒绝", ja: "拒否", en: "Denied")
        case "expired": text("过期没回", ja: "期限切れ", en: "Expired")
        case "pending": text("还在等", ja: "待機中", en: "Waiting")
        default: status
        }
    }
    static var developerApprovalsFooter: String {
        text(
            "同意率：同意 ÷（同意 + 拒绝），过期没回的不算。回应用时：从问你到你点同意或拒绝。",
            ja: "承認率：承認 ÷（承認 + 拒否）。期限切れは数えません。応答までの時間：確認を出してからあなたが承認か拒否を押すまで。",
            en: "Approval rate: approved ÷ (approved + denied); expired ones don't count. Time to answer: from the request until you approved or denied.")
    }

    static var developerModels: String { text("模型和花费", ja: "モデルと費用", en: "Models and spend") }
    static var developerSpend: String { text("估算花费", ja: "推定費用", en: "Estimated spend") }
    static func developerModelDetail(calls: Int, input: Int, output: Int, cacheHit: Double?) -> String {
        let cache = cacheHit.map { $0.formatted(.percent.precision(.fractionLength(0))) } ?? developerNoData
        return text(
            "\(calls) 次 · 输入 \(input.formatted()) · 输出 \(output.formatted()) · 缓存命中 \(cache)",
            ja: "\(calls) 回 · 入力 \(input.formatted()) · 出力 \(output.formatted()) · キャッシュ \(cache)",
            en: "\(calls) calls · in \(input.formatted()) · out \(output.formatted()) · cache \(cache)")
    }
    static var developerUnpriced: String { text("没配价格", ja: "価格未設定", en: "No price set") }
    static var developerModelsFooter: String {
        text(
            "按模型列出调用次数和 token 数。缓存命中：服务方报了缓存的调用里，从缓存读的输入占输入的比例。估算花费：按配置里每个模型的单价算，没配价格的模型不计入。",
            ja: "モデルごとの呼び出し回数とトークン数。キャッシュ：キャッシュを報告した呼び出しのうち、キャッシュから読んだ入力の割合。推定費用：設定にある各モデルの単価で計算し、価格のないモデルは含めません。",
            en: "Calls and tokens per model. Cache: share of input read from cache, among calls whose provider reported caching. Estimated spend: priced from each model's configured rates; models without a price are left out.")
    }

    static var developerActions: String { text("做过的事", ja: "やったこと", en: "Actions taken") }
    static func developerActionState(_ state: String) -> String {
        switch state {
        case "asked": text("等你同意", ja: "確認待ち", en: "Asked")
        case "started": text("在做", ja: "実行中", en: "Started")
        case "done": text("做成", ja: "完了", en: "Done")
        case "not_done": text("没做成", ja: "未完了", en: "Not done")
        case "unknown": text("结果不明", ja: "結果不明", en: "Unknown")
        default: state
        }
    }
    static var developerActionsFooter: String {
        text(
            "有后果的对外动作（发邮件、改日程这类），按工具分开数，工具名从记录里读。",
            ja: "外に影響する操作（メール送信、予定の変更など）をツールごとに数えます。ツール名は記録から読みます。",
            en: "Actions with outside effects (sending mail, changing events and so on), counted per tool; tool names come from the record.")
    }

    static var developerProposals: String { text("提案", ja: "提案", en: "Proposals") }
    static var developerConditionTasks: String { text("条件任务", ja: "条件タスク", en: "Condition tasks") }
    static var developerConditionMet: String { text("触发次数", ja: "条件成立の回数", en: "Times met") }
    static var developerConditionFooter: String {
        text("现在每种状态各有几个，不按时段切。", ja: "今それぞれの状態にある件数です。期間では区切りません。", en: "How many are in each state now, not cut by period.")
    }

    static var developerMemory: String { text("记忆", ja: "記憶", en: "Memory") }
    static var developerActiveMemories: String { text("现有记忆", ja: "今ある記憶", en: "Active memories") }
    static func developerBatchTitle(kind: String, undone: Bool) -> String {
        undone ? text("\(kind)（已撤回）", ja: "\(kind)（取り消し済み）", en: "\(kind) (undone)") : kind
    }
    static func developerBatchValue(count: Int, created: Int, updated: Int, trashed: Int) -> String {
        text(
            "\(count) 批：新增 \(created)、修改 \(updated)、作废 \(trashed)",
            ja: "\(count) 回：追加 \(created)、変更 \(updated)、破棄 \(trashed)",
            en: "\(count) batches: \(created) added, \(updated) changed, \(trashed) trashed")
    }
    static func developerMemoryChange(_ kind: String) -> String {
        switch kind {
        case "created": text("新增", ja: "追加", en: "Added")
        case "updated": text("自动修改", ja: "自動で変更", en: "Changed automatically")
        case "edited": text("你改过", ja: "あなたが編集", en: "Edited by you")
        case "reaffirmed": text("再次确认", ja: "再確認", en: "Confirmed again")
        case "restored": text("恢复", ja: "復元", en: "Restored")
        default: kind
        }
    }
    static var developerMemoryRetired: String { text("作废", ja: "破棄", en: "Retired") }
    static var developerMemoryFooter: String {
        text(
            "现有记忆：状态为有效的条数。新增、修改、确认、恢复：这段时间里记忆历史里各有几条。作废：这段时间里被归档或放进回收站、现在还在那个状态的条数，按最后改动时间算。下面按整理的种类列这段时间开始的批次，种类从服务器的种类表读。",
            ja: "今ある記憶：有効な状態の件数。追加・変更・再確認・復元：この期間の記憶の履歴にそれぞれ何件あるか。破棄：この期間にアーカイブかゴミ箱に移され、今もその状態のもの。最後の変更時刻で数えます。下には、この期間に始まった整理を種類ごとに並べます。種類はサーバーの一覧から読みます。",
            en: "Active memories: entries in the active state. Added, changed, confirmed, restored: how many entries of each the memory history holds for this period. Retired: archived or moved to the trash in this period and still there, by last change time. Below are batches started in this period by kind; kinds come from the server's list.")
    }

    static var developerStatus: String { text("状态", ja: "状態", en: "Status") }
    static var aboutService: String { text("服务", ja: "サービス", en: "Service") }
    static var aboutServiceNormal: String { text("正常", ja: "正常", en: "Normal") }
    static var aboutServiceTrouble: String { text("有问题", ja: "問題あり", en: "Having trouble") }

    static var developerCache: String { text("缓存命中", ja: "キャッシュ", en: "Prompt cache") }
    static var developerCacheHitRate: String { text("命中率", ja: "ヒット率", en: "Hit rate") }
    static var developerCacheUnreported: String { text("没报缓存的调用", ja: "キャッシュ未報告の呼び出し", en: "Calls without cache data") }
    static var developerCacheReleases: String { text("按版本", ja: "バージョン別", en: "By release") }
    static var developerCacheMisses: String { text("没命中的原因", ja: "ヒットしなかった理由", en: "Why the cache missed") }
    static var developerChartRate: String { text("命中率", ja: "ヒット率", en: "Hit rate") }
    static var developerChartModel: String { text("模型", ja: "モデル", en: "Model") }
    static var developerChartRelease: String { text("上线", ja: "リリース", en: "Release") }
    static func developerReleaseName(_ release: String) -> String {
        let parts = release.split(separator: "-")
        guard parts.count >= 4 else { return release }
        return "\(parts[1])-\(parts[2]) \(parts[3].prefix(7))"
    }
    static func developerReleaseDetail(calls: Int, top: DeveloperOverview.CacheMiss?) -> String {
        guard let top else {
            return text("\(calls) 次调用 · 没有没命中", ja: "\(calls) 回 · ヒット漏れなし", en: "\(calls) calls · no misses")
        }
        let cause = developerCacheCause(top.cause)
        return text(
            "\(calls) 次调用 · 最多：\(cause) \(top.count) 次",
            ja: "\(calls) 回 · 最多：\(cause) \(top.count) 回",
            en: "\(calls) calls · most: \(cause) ×\(top.count)")
    }
    static func developerMissedTokens(_ tokens: Int) -> String {
        text("白算 \(tokens.formatted()) token", ja: "再計算 \(tokens.formatted()) トークン", en: "\(tokens.formatted()) tokens recomputed")
    }
    static func developerCacheCause(_ cause: String) -> String {
        switch cause {
        case "model_changed": text("换了模型", ja: "モデルが変わった", en: "Model changed")
        case "system_changed": text("系统提示变了", ja: "システムプロンプトが変わった", en: "System prompt changed")
        case "tools_changed": text("工具定义变了", ja: "ツール定義が変わった", en: "Tools changed")
        case "compacted": text("对话被压缩", ja: "会話が圧縮された", en: "Conversation compacted")
        case "messages_changed": text("历史消息被改", ja: "履歴が書き換えられた", en: "History rewritten")
        case "settings_changed": text("请求设置变了", ja: "リクエスト設定が変わった", en: "Request settings changed")
        case "expired_or_short": text("缓存过期或内容太短", ja: "期限切れか短すぎる", en: "Expired or too short")
        default: cause
        }
    }
    static func developerCacheFooter(floor: Double, drop: Double) -> String {
        let line = floor.formatted(.percent.precision(.fractionLength(0)))
        let points = Int((drop * 100).rounded())
        return text(
            "命中率：服务方报了缓存的调用里，从缓存读的输入占全部输入的比例，按天、按模型画，竖线是每次上线。低于 \(line) 标红；某一版比上一版低 \(points) 个百分点以上，也标红。没命中的原因：把每次请求和同一对话上一次请求逐段比对（只比哈希，不看原文），报最早不一样的那一段；什么都没变却没命中，算缓存过期或内容太短。白算：上一次的输入里没能从缓存读的部分。",
            ja: "ヒット率：キャッシュを報告した呼び出しのうち、キャッシュから読んだ入力の割合。日別・モデル別に描き、縦線はリリース。\(line) 未満は赤。前の版より \(points) ポイント以上下がった版も赤。理由：各リクエストを同じ会話の前回とパートごとに比べ（ハッシュのみ、本文は見ない）、最初に違った部分を示します。何も変わらずヒットしなければ期限切れか短すぎ。再計算：前回の入力のうちキャッシュから読めなかった分。",
            en: "Hit rate: share of input read from cache, among calls whose provider reported caching, per day and model; vertical lines mark releases. Below \(line) is red, and so is a release more than \(points) points below the one before it. Why it missed: each request is compared part by part with the previous one in the same conversation (hashes only, never content), and the earliest difference is shown; no difference but a miss means it expired or was too short. Recomputed: the part of the previous input that wasn't read from cache.")
    }
}
