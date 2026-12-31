import Foundation
import HimawariCore

extension M {
    static var memoryBackgroundName: String {
        text("记忆后台整理", ja: "記憶のバックグラウンド整理", en: "Background memory upkeep")
    }

    static func memoryBackgroundValue(_ state: String) -> String {
        switch state {
        case "normal": text("正常", ja: "正常", en: "Normal")
        case "paused": text("暂停了", ja: "一時停止中", en: "Paused")
        case "backlog": text("有积压", ja: "滞留あり", en: "Backlog")
        case "retrying": text("等重试", ja: "再試行待ち", en: "Retrying")
        case "gave_up": text("有放弃", ja: "断念あり", en: "Gave up")
        case "not_running": text("没在跑", ja: "停止中", en: "Not running")
        default: state
        }
    }

    static func memoryWorkName(_ name: String) -> String {
        switch name {
        case "memory-cascade": text("连带修改", ja: "連動修正", en: "Linked changes")
        case "memory-recheck": text("重新核对来源", ja: "出どころの再確認", en: "Source recheck")
        case "memory-dream": text("做梦", ja: "夢", en: "Dreaming")
        case "memory-episode": text("对话片段总结", ja: "会話のまとめ", en: "Conversation summaries")
        default: name
        }
    }

    static func memoryWorkNote(_ name: String) -> String {
        switch name {
        case "memory-cascade":
            text("一条记忆改了以后，跟着改相关的记忆", ja: "記憶が変わったとき、関連する記憶も合わせて直します", en: "When a memory changes, related memories are updated to match")
        case "memory-recheck":
            text("把以前没核对清楚的记忆，按这句话是谁说的重新核对一遍", ja: "以前確認しきれなかった記憶を、誰の言葉かで確認し直します", en: "Checks memories that weren't settled before, by who said them")
        case "memory-episode":
            text("把聊完的一段对话总结成一段经历", ja: "終わった会話をひとつの出来事としてまとめます", en: "Turns a finished stretch of chat into one remembered episode")
        default: ""
        }
    }

    static func memoryWorkCount(_ name: String, count: Int, more: Bool) -> String {
        let number = more ? "\(count)+" : "\(count)"
        return name == "memory-episode"
            ? text("\(number) 段", ja: "\(number) 件", en: "\(number)")
            : text("\(number) 条", ja: "\(number) 件", en: "\(number)")
    }

    static func memoryQueuedSince(_ name: String, at: String) -> String {
        name == "memory-episode"
            ? text("最早 \(at) 聊完的一段", ja: "最も古いものは \(at) に終わった会話", en: "Oldest finished at \(at)")
            : text("最早 \(at) 排上", ja: "最も古いものは \(at) から待機", en: "Oldest queued at \(at)")
    }

    static var memoryNothingToSummarize: String {
        text("没有要总结的", ja: "まとめるものはありません", en: "Nothing to summarize")
    }

    static func memoryDreamNote(_ dream: ServerStatus.MemoryBackground.Dream, now: Date) -> String {
        let done = dream.lastCompletedAt.flatMap(Timestamp.parse).map { M.statusMoment($0, now: now) }
        switch dream.state {
        case "off":
            return text("记住新的事关着，或者没开做梦", ja: "新しいことを覚える設定がオフ、または夢がオフです", en: "Remembering new things or dreaming is off")
        case "due":
            let since = dream.dueSince.flatMap(Timestamp.parse).map { M.statusMoment($0, now: now) } ?? ""
            return text("\(since) 起该做了", ja: "\(since) から実行待ち", en: "Due since \(since)")
        default:
            let left = max(1, dream.ownerMessagesNeeded - dream.ownerMessagesSince)
            let next = dream.ownerMessagesSince == 0
                ? text("下次在你再聊以后", ja: "次はあなたがまた話してから", en: "Next after you chat again")
                : text("下次在你再聊 \(left) 句以后，或者明天", ja: "次はあなたがあと \(left) 回話したあと、または明日", en: "Next after \(left) more messages from you, or tomorrow")
            guard let done else { return next }
            return text("\(done) 做过，\(next)", ja: "\(done) に実施。\(next)", en: "Done \(done). \(next)")
        }
    }

    static func memoryDreamValue(_ state: String) -> String {
        switch state {
        case "off": text("不做", ja: "しない", en: "Off")
        case "due": text("该做了", ja: "実行待ち", en: "Due")
        default: text("不用做", ja: "不要", en: "Not needed")
        }
    }

    static func memoryFailureReason(_ code: String) -> String {
        switch code {
        case "PORT_CONFLICT":
            text("执行权或预算核对没通过", ja: "実行権か予算の確認が通りませんでした", en: "The run lock or budget check didn't pass")
        case "AI_GATEWAY_AUTH_REJECTED":
            text("模型网关拒绝了请求", ja: "モデルのゲートウェイがリクエストを拒否しました", en: "The model gateway refused the request")
        case "MEMORY_CASCADE_RESPONSE_INVALID":
            text("模型回的格式不对", ja: "モデルの返答の形式が正しくありません", en: "The model's answer was malformed")
        default:
            statusReason(code) ?? code
        }
    }

    static func memoryCost(charged: Bool) -> String {
        charged
            ? text("花了钱，算一次", ja: "費用が発生し、1 回に数えます", en: "it was paid for and counts as a try")
            : text("没花钱，不算次数", ja: "費用は発生せず、回数に数えません", en: "nothing was paid and it doesn't count as a try")
    }

    static func memoryRetryNote(_ retry: ServerStatus.MemoryBackground.Retry, now: Date) -> String {
        let failed = Timestamp.parse(retry.failedAt).map { M.statusMoment($0, now: now) } ?? ""
        let reason = memoryFailureReason(retry.code)
        let cost = retry.charged
            ? text("花了钱", ja: "費用あり", en: "paid")
            : text("没花钱", ja: "費用なし", en: "nothing paid")
        return text("\(failed) 没做成：\(reason)（\(cost)）· 已等 \(retry.failures) 次", ja: "\(failed) に失敗：\(reason)（\(cost)）· \(retry.failures) 回目の待機", en: "Failed at \(failed): \(reason) (\(cost)) · waited \(retry.failures) times")
    }

    static func memoryRetryAt(_ retry: ServerStatus.MemoryBackground.Retry, now: Date) -> String {
        let at = Timestamp.parse(retry.retryAt).map { M.statusMoment($0, now: now) } ?? ""
        return text("\(at) 再试", ja: "\(at) に再試行", en: "Retry at \(at)")
    }

    static func memoryInterval(_ milliseconds: Int) -> String {
        statusDuration(TimeInterval(milliseconds) / 1_000)
    }

    static func memoryBackgroundRowDetail(_ detail: ServerStatus.MemoryBackground, now: Date) -> String? {
        let moment = { (value: String?) in value.flatMap(Timestamp.parse).map { M.statusMoment($0, now: now) } ?? "" }
        switch detail.state {
        case "backlog":
            if let item = detail.queue.first(where: \.late) {
                let count = memoryWorkCount(item.name, count: item.count, more: item.more)
                return text("\(count)\(memoryWorkName(item.name))等着做，最早 \(moment(item.oldestAt)) 排上", ja: "\(memoryWorkName(item.name)) \(count) が待機中。最も古いものは \(moment(item.oldestAt)) から", en: "\(count) \(memoryWorkName(item.name).lowercased()) waiting, oldest since \(moment(item.oldestAt))")
            }
            return text("做梦 \(moment(detail.dream?.dueSince)) 起该做了", ja: "夢は \(moment(detail.dream?.dueSince)) から実行待ち", en: "Dreaming due since \(moment(detail.dream?.dueSince))")
        case "retrying":
            guard let retry = detail.retries.first else { return nil }
            let cost = retry.charged
                ? text("花了钱", ja: "費用あり", en: "paid")
                : text("没花钱", ja: "費用なし", en: "nothing paid")
            return text("\(moment(retry.failedAt)) 没做成，\(moment(retry.retryAt)) 再试，\(cost)", ja: "\(moment(retry.failedAt)) に失敗、\(moment(retry.retryAt)) に再試行（\(cost)）", en: "Failed at \(moment(retry.failedAt)), retrying at \(moment(retry.retryAt)), \(cost)")
        case "gave_up":
            return text("最近 24 小时放弃了 \(detail.gaveUpLastDay) 批", ja: "直近 24 時間で \(detail.gaveUpLastDay) 件を断念", en: "Gave up on \(detail.gaveUpLastDay) in the last 24 hours")
        case "not_running":
            return text("服务开着，但后台整理 \(moment(detail.since)) 后没再检查", ja: "サービスは動いていますが、\(moment(detail.since)) 以降確認していません", en: "The service is up, but no check since \(moment(detail.since))")
        case "paused":
            return text("“\(rememberNew)”关着，后台整理也停着", ja: "「\(rememberNew)」がオフのため止まっています", en: "Stopped while “\(rememberNew)” is off")
        default:
            return nil
        }
    }

    static func memoryBackgroundSummary(_ state: String) -> (title: String, detail: String)? {
        switch state {
        case "backlog":
            return (title: text("记忆后台整理有积压", ja: "記憶のバックグラウンド整理に滞留があります", en: "Background memory upkeep has a backlog"),
                    detail: text("回答不受影响，积压做完会自己变回正常。", ja: "回答には影響しません。滞留が片付くと自動で正常に戻ります。", en: "Answers aren't affected. It returns to normal on its own once the backlog clears."))
        case "retrying":
            return (title: text("记忆后台整理在等重试", ja: "記憶のバックグラウンド整理が再試行待ちです", en: "Background memory upkeep is waiting to retry"),
                    detail: text("回答不受影响，重试成功会自己变回正常。", ja: "回答には影響しません。再試行に成功すると自動で正常に戻ります。", en: "Answers aren't affected. It returns to normal on its own once a retry works."))
        case "gave_up":
            return (title: text("记忆后台整理有放弃的", ja: "記憶のバックグラウンド整理で断念したものがあります", en: "Background memory upkeep gave up on something"),
                    detail: text("回答不受影响。放弃的那批不会再做，24 小时后这里变回正常。", ja: "回答には影響しません。断念したものは再実行せず、24 時間後にここは正常に戻ります。", en: "Answers aren't affected. What it gave up on won't be retried; this returns to normal after 24 hours."))
        case "not_running":
            return (title: text("记忆后台整理没在跑", ja: "記憶のバックグラウンド整理が止まっています", en: "Background memory upkeep isn't running"),
                    detail: text("回答不受影响，但记忆的连带修改、做梦和片段总结都停着。", ja: "回答には影響しませんが、記憶の連動修正・夢・会話のまとめが止まっています。", en: "Answers aren't affected, but linked changes, dreaming and conversation summaries are on hold."))
        default:
            return nil
        }
    }

    static func memoryBackgroundHeadline(_ detail: ServerStatus.MemoryBackground) -> String {
        switch detail.state {
        case "normal": text("正常", ja: "正常", en: "Normal")
        case "paused": text("暂停了", ja: "一時停止中", en: "Paused")
        case "backlog":
            detail.working == nil
                ? text("有积压", ja: "滞留あり", en: "Backlog")
                : text("有积压，正在做", ja: "滞留あり、処理中", en: "Backlog, working on it")
        case "retrying": text("在等重试", ja: "再試行待ち", en: "Waiting to retry")
        case "gave_up": text("最近 24 小时有放弃的", ja: "直近 24 時間に断念あり", en: "Gave up on something in the last 24 hours")
        case "not_running": text("没在跑", ja: "停止中", en: "Not running")
        default: detail.state
        }
    }

    static func memoryBackgroundExplanation(_ detail: ServerStatus.MemoryBackground, now: Date) -> String {
        let moment = { (value: String?) in value.flatMap(Timestamp.parse).map { M.statusMoment($0, now: now) } ?? "" }
        let interval = memoryInterval(detail.checkEveryMs)
        switch detail.state {
        case "backlog":
            let working = detail.working.map { name in
                M.text("正在做\(M.memoryWorkName(name))。", ja: "\(M.memoryWorkName(name))を処理中です。", en: "Working on \(M.memoryWorkName(name).lowercased()).")
            } ?? ""
            let late = memoryInterval(detail.lateAfterMs)
            if let item = detail.queue.first(where: \.late) {
                let count = memoryWorkCount(item.name, count: item.count, more: item.more)
                return text("\(count)\(memoryWorkName(item.name))等着做，最早 \(moment(item.oldestAt)) 排上，已经超过\(late)。\(working)", ja: "\(memoryWorkName(item.name)) \(count) が待機中で、最も古いものは \(moment(item.oldestAt)) から \(late) 以上経っています。\(working)", en: "\(count) \(memoryWorkName(item.name).lowercased()) waiting; the oldest has waited since \(moment(item.oldestAt)), over \(late). \(working)")
            }
            return text("做梦从 \(moment(detail.dream?.dueSince)) 起该做了，已经超过\(late)。\(working)", ja: "夢は \(moment(detail.dream?.dueSince)) から実行待ちで、\(late) 以上経っています。\(working)", en: "Dreaming has been due since \(moment(detail.dream?.dueSince)), over \(late). \(working)")
        case "retrying":
            guard let retry = detail.retries.first else { return "" }
            return text("\(memoryWorkName(retry.name)) \(moment(retry.failedAt)) 没做成：\(memoryFailureReason(retry.code))，\(memoryCost(charged: retry.charged))。\(moment(retry.retryAt)) 再试，再失败就把间隔翻倍。", ja: "\(memoryWorkName(retry.name))は \(moment(retry.failedAt)) に失敗しました：\(memoryFailureReason(retry.code))。\(memoryCost(charged: retry.charged))。\(moment(retry.retryAt)) に再試行し、また失敗したら間隔を倍にします。", en: "\(memoryWorkName(retry.name)) failed at \(moment(retry.failedAt)): \(memoryFailureReason(retry.code)); \(memoryCost(charged: retry.charged)). It retries at \(moment(retry.retryAt)) and doubles the wait after each failure.")
        case "gave_up":
            return text("最近 24 小时有 \(detail.gaveUpLastDay) 批试了 \(detail.gaveUpAfterAttempts) 次都没成，已经放弃，不会再做。", ja: "直近 24 時間で \(detail.gaveUpLastDay) 件が \(detail.gaveUpAfterAttempts) 回試しても成功せず、断念しました。再実行はしません。", en: "In the last 24 hours, \(detail.gaveUpLastDay) failed \(detail.gaveUpAfterAttempts) paid tries and were given up; they won't be retried.")
        case "not_running":
            let alerted = detail.alertedAt == nil ? "" : text("已推送提醒。", ja: "通知済みです。", en: "An alert was sent.")
            return text("服务开着，后台整理 \(moment(detail.since)) 之后一次都没检查（应该每\(interval)一次）。\(alerted)", ja: "サービスは動いていますが、\(moment(detail.since)) 以降一度も確認していません（\(interval) ごとのはずです）。\(alerted)", en: "The service is up, but there's been no check since \(moment(detail.since)) (it should check every \(interval)). \(alerted)")
        case "paused":
            return text("你在记忆页关了“\(rememberNew)”，后台整理也停着，打开后接着做。", ja: "記憶ページで「\(rememberNew)」をオフにしたため止まっています。オンにすると再開します。", en: "You turned off “\(rememberNew)” on the Memory page, so upkeep is paused. It resumes when you turn it back on.")
        default:
            let next = detail.nextPassAt == nil ? "" : text("，下次 \(moment(detail.nextPassAt))", ja: "、次回 \(moment(detail.nextPassAt))", en: ", next at \(moment(detail.nextPassAt))")
            return text("在跑，没有积压。上次检查 \(moment(detail.lastPassAt))\(next)。", ja: "動いていて滞留はありません。前回の確認 \(moment(detail.lastPassAt))\(next)。", en: "Running with no backlog. Last check \(moment(detail.lastPassAt))\(next).")
        }
    }

    static var memoryWaitingHeader: String { text("等着做", ja: "待機中", en: "Waiting") }
    static var memoryRetryHeader: String { text("等着重试", ja: "再試行待ち", en: "Waiting to retry") }
    static var memoryLastDayHeader: String { text("最近 24 小时", ja: "直近 24 時間", en: "Last 24 hours") }
    static var memoryDone: String { text("做完", ja: "完了", en: "Done") }
    static func memoryGaveUp(_ attempts: Int) -> String {
        text("试了 \(attempts) 次都没成、放弃", ja: "\(attempts) 回試して断念", en: "Gave up after \(attempts) tries")
    }
    static func memoryBatches(_ count: Int) -> String {
        text("\(count) 批", ja: "\(count) 件", en: "\(count)")
    }
    static var memoryOpenTidyUps: String { text("看整理记录", ja: "整理の記録を見る", en: "See tidy-ups") }

    static func memoryBackgroundFooter(_ detail: ServerStatus.MemoryBackground) -> String {
        let interval = memoryInterval(detail.checkEveryMs)
        let late = memoryInterval(detail.lateAfterMs)
        return text(
            "每\(interval)检查一次。排上超过\(late)还没开始做、在等重试，或最近 24 小时有放弃的，会变黄；服务开着但后台整理没在跑，会变红。“\(memoryOpenTidyUps)”打开记忆页的“\(recentTidyUps)”，可以撤回。",
            ja: "\(interval) ごとに確認します。待機が \(late) を超えて始まらない、再試行待ち、または直近 24 時間に断念があると黄色、サービスは動いているのに整理が止まっていると赤になります。「\(memoryOpenTidyUps)」は記憶ページの「\(recentTidyUps)」を開き、取り消しもできます。",
            en: "Checks every \(interval). Turns yellow when something has waited over \(late) without starting, is waiting to retry, or was given up in the last 24 hours; red when the service is up but upkeep isn't running. “\(memoryOpenTidyUps)” opens “\(recentTidyUps)” on the Memory page, where you can undo."
        )
    }
}
