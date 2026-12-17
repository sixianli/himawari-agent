import Foundation
import HimawariCore

extension M {
    static var doneActionsTitle: String { text("做过的事", ja: "やったこと", en: "What Himawari Did") }

    static func doneActionsUndoable(_ count: Int) -> String {
        text("\(count) 件可撤回", ja: "\(count) 件取り消せます", en: "\(count) can be undone")
    }

    static var doneActionsLoadFailed: String { text("没读到做过的事，下拉再试一次", ja: "読み込めませんでした。引っ張って再試行", en: "Couldn't load. Pull to try again") }
    static var doneActionsEmpty: String { text("Himawari 还没替你做过要记下来的事", ja: "記録するようなことはまだしていません", en: "Nothing to list yet") }
    static var doneActionsLoadMore: String { text("再往前看", ja: "さらに前を見る", en: "Show earlier") }

    static func doneActionsDay(_ day: DoneActionDay) -> String {
        switch day {
        case .today: text("今天", ja: "今日", en: "Today")
        case .yesterday: text("昨天", ja: "昨日", en: "Yesterday")
        case let .day(month, day): text("\(month) 月 \(day) 日", ja: "\(month)月\(day)日", en: "\(month)/\(day)")
        }
    }

    static var doneActionsHoldGroup: String { text("撤回", ja: "取り消し", en: "Undo") }
    static var doneActionsHoldLabel: String { text("发出前等几秒", ja: "送る前に待つ秒数", en: "Wait before sending") }
    static func doneActionsSeconds(_ seconds: Int) -> String { text("\(seconds) 秒", ja: "\(seconds) 秒", en: "\(seconds)s") }
    static var doneActionsHoldFoot: String {
        text("发信和连接应用的写操作先等这么久再做，等的时候对话底部能撤回。0 秒就是马上做。", ja: "メール送信や連携アプリへの書き込みは、この時間待ってから実行します。待っている間は会話の下で取り消せます。0 秒ならすぐ実行します。", en: "Sending mail and writing to connected apps wait this long first, and you can take them back from the bottom of the chat meanwhile. 0 seconds means right away.")
    }

    static func doneActionsHoldReason(_ seconds: Int) -> String {
        text("发出前等 \(seconds) 秒", ja: "送る前に \(seconds) 秒待つ", en: "Wait \(seconds)s before sending")
    }

    static func doneActionsReason(_ change: DoneActionsStore.Change, _ count: Int) -> String {
        switch change {
        case .undo: text("撤回 \(count) 件做过的事", ja: "\(count) 件を取り消す", en: "Undo \(count)")
        case .withdraw: text("取消 \(count) 件还没做的事", ja: "まだの \(count) 件をやめる", en: "Stop \(count) before it happens")
        case .tryUndo: text("试着撤回 \(count) 件做过的事", ja: "\(count) 件の取り消しを試す", en: "Try to undo \(count)")
        }
    }

    static func doneActionState(_ entry: DoneAction) -> String {
        switch entry.undo {
        case .withdrawable: return text("等着做，还能撤回", ja: "待機中。まだ取り消せます", en: "Waiting, can still be stopped")
        case .available: return text("可以撤回", ja: "取り消せます", en: "Can be undone")
        case .attempt: return text("可以试着撤回", ja: "取り消しを試せます", en: "Can try to undo")
        case .undoing: return text("正在撤回", ja: "取り消し中", en: "Undoing")
        case .undone: return text("已撤回", ja: "取り消しました", en: "Undone")
        case .changed: return text("没撤回：你之后改过它", ja: "取り消していません：あとで変更されています", en: "Not undone: you changed it later")
        case .gone: return text("没撤回：它已经不在了", ja: "取り消していません：もうありません", en: "Not undone: it's already gone")
        case .failed: return text("没撤回成功", ja: "取り消せませんでした", en: "Undo didn't go through")
        case .none: break
        }
        switch entry.state {
        case .waiting, .running: return text("正在做", ja: "実行中", en: "In progress")
        case .withdrawn: return text("撤回了，没做", ja: "取り消したので実行していません", en: "Stopped before it happened")
        case .notDone: return text("没做成", ja: "できませんでした", en: "Didn't go through")
        case .unknown: return text("不确定做成没有", ja: "できたか不明", en: "Not sure it went through")
        case .done: return text("撤不回", ja: "取り消せません", en: "Can't be undone")
        }
    }

    static func doneActionNote(_ entry: DoneAction) -> String? {
        switch entry.undo {
        case .changed:
            return text("你在它之后又改过，为了不盖掉你的改动，没有撤回。要撤就去原来的地方直接改。", ja: "そのあとで変更されているので、変更を上書きしないよう取り消していません。元の場所で直接変えてください。", en: "You changed it afterwards, so Himawari left it alone rather than overwrite your change. Change it where it lives instead.")
        case .gone:
            return text("它已经被删掉或不在了，没什么可撤的。", ja: "すでに削除されたかなくなっているので、取り消すものがありません。", en: "It was already removed, so there's nothing to undo.")
        case .failed:
            return text("撤回时出了错，原来的样子没动。可以过一会儿再试，或者在主对话里让 Himawari 处理。", ja: "取り消し中にエラーが起き、元の状態は変わっていません。少し待って再試行するか、メインの会話で Himawari に頼んでください。", en: "Something went wrong while undoing, and nothing was changed. Try again later, or ask Himawari in the main chat.")
        case .none where entry.state == .done:
            return text("这件事做了就收不回来。下次想留反悔的时间，可以在“做过的事”最下面调长发出前等的秒数。", ja: "これは実行すると元に戻せません。考え直す時間がほしいときは、「やったこと」のいちばん下で送る前に待つ秒数を長くできます。", en: "Once done, this can't be taken back. To leave time to change your mind, raise the wait before sending at the bottom of this list.")
        default:
            return nil
        }
    }

    static var doneActionTryNote: String {
        text("这件事没有现成的撤回，Himawari 会先写出要怎么补救，给你一张卡看清楚，你同意了才做。", ja: "これには用意された取り消し方法がありません。Himawari が直し方を書いてカードで見せ、あなたが同意してから実行します。", en: "There's no built-in undo for this. Himawari will write up how to fix it and show you a card first; nothing happens until you agree.")
    }

    static var doneActionTried: String {
        text("交给 Himawari 了：它会在主对话里发一张卡，写清要怎么补救，你同意了才做。", ja: "Himawari に頼みました。直し方をメインの会話のカードで見せ、同意してから実行します。", en: "Handed to Himawari. It will post a card in the main chat showing how it plans to fix this; nothing happens until you agree.")
    }

    static var doneActionUndo: String { text("撤回", ja: "取り消す", en: "Undo") }
    static var doneActionFileUndo: String { text("撤回这个文件（回到改之前）", ja: "このファイルを元に戻す（変更前に戻す）", en: "Undo This File (Back to Before)") }
    static var doneActionTry: String { text("试着撤回", ja: "取り消しを試す", en: "Try to undo") }
    static var doneActionChangeFailed: String { text("没撤成，再试一次", ja: "できませんでした。もう一度", en: "That didn't go through. Try again") }

    static var doneActionWhenLabel: String { text("什么时候", ja: "いつ", en: "When") }
    static var doneActionBasisLabel: String { text("凭什么做的", ja: "なぜできたか", en: "Why it was allowed") }
    static var doneActionTaskLabel: String { text("属于哪件事", ja: "どの件か", en: "Part of") }
    static var doneActionContentLabel: String { text("内容", ja: "内容", en: "Content") }
    static var doneActionUndoneLabel: String { text("撤回于", ja: "取り消し", en: "Undone") }

    static func doneActionBasis(_ basis: DoneAction.Basis?) -> String {
        switch basis {
        case .approved: text("你在对话里点了同意", ja: "会話で同意しました", en: "You approved it in the chat")
        case .rule: text("照规则做的", ja: "ルールどおり", en: "By a rule")
        case .allowance: text("“不用再问”里给过的授权", ja: "「もう聞かない」で許可済み", en: "Allowed in No More Asking")
        case .option: text("你在这件事里选了不用再问", ja: "この件では聞かなくていいと選びました", en: "You chose not to be asked for this task")
        case .policy: text("照默认做法，这类事不用问你", ja: "既定でこの種のことは確認不要", en: "By default this kind of thing doesn't need asking")
        case nil: text("没记下", ja: "記録なし", en: "Not recorded")
        }
    }

    static func doneActionBasisText(_ entry: DoneAction) -> String {
        entry.basisNote?.text(for: Locale.preferredLanguages) ?? doneActionBasis(entry.basis)
    }

    static func doneActionBatchTitle(_ batch: DoneActionBatch) -> String {
        let saved = batch.count(.saved), updated = batch.count(.updated), forgotten = batch.count(.forgotten)
        var zh: [String] = [], ja: [String] = [], en: [String] = []
        if saved > 0 { zh.append("存了 \(saved) 条"); ja.append("\(saved) 件覚えた"); en.append("saved \(saved)") }
        if updated > 0 { zh.append("改了 \(updated) 条"); ja.append("\(updated) 件直した"); en.append("updated \(updated)") }
        if forgotten > 0 { zh.append("作废了 \(forgotten) 条"); ja.append("\(forgotten) 件無効にした"); en.append("forgot \(forgotten)") }
        let english = en.joined(separator: ", ")
        return text(
            zh.joined(separator: "、") + "记忆",
            ja: "記憶を" + ja.joined(separator: "、"),
            en: String(english.prefix(1)).uppercased() + String(english.dropFirst()) + (saved + updated + forgotten == 1 ? " memory" : " memories")
        )
    }

    static func doneActionAsked(_ ask: String) -> String {
        text("“\(ask)”", ja: "「\(ask)」", en: "“\(ask)”")
    }

    static func doneActionBatchWhen(_ batch: DoneActionBatch, now: Date) -> String {
        let when = doneActionWhen(batch.createdAt, now: now)
        guard let ask = batch.ask else { return when }
        return text("\(when)，你说“\(ask)”", ja: "\(when)、あなたが「\(ask)」と言いました", en: "\(when), you said “\(ask)”")
    }

    static func doneActionBatchSection(_ change: DoneAction.MemoryChange) -> String {
        switch change {
        case .forgotten: text("作废的记忆", ja: "無効にした記憶", en: "Forgotten")
        case .updated: text("改了的", ja: "直した記憶", en: "Updated")
        case .saved: text("新存的", ja: "新しく覚えた記憶", en: "Saved")
        }
    }

    static func doneActionUndoMemory(_ change: DoneAction.MemoryChange?) -> String {
        switch change {
        case .forgotten: text("恢复这条记忆", ja: "この記憶を戻す", en: "Restore This Memory")
        case .saved, .updated: text("撤回这条记忆的改动", ja: "この記憶の変更を取り消す", en: "Undo This Change")
        case nil: doneActionUndo
        }
    }

    static func doneActionUndoShort(_ change: DoneAction.MemoryChange?) -> String {
        change == .forgotten ? text("恢复", ja: "戻す", en: "Restore") : doneActionUndo
    }

    static func doneActionUndoAll(_ batch: DoneActionBatch) -> String {
        batch.undoable.allSatisfy { $0.memoryChange == .forgotten }
            ? text("全部恢复", ja: "すべて戻す", en: "Restore All")
            : text("全部撤回", ja: "すべて取り消す", en: "Undo All")
    }

    static func doneActionMemoryState(_ entry: DoneAction) -> String? {
        switch entry.undo {
        case .undone: entry.memoryChange == .forgotten ? text("已恢复", ja: "戻しました", en: "Restored") : doneActionState(entry)
        case .available, .none: nil
        default: doneActionState(entry)
        }
    }

    static var doneActionWhyLabel: String { text("为什么没先问你：", ja: "先に聞かなかった理由：", en: "Why it didn't ask first: ") }
    static var doneActionMemoryHidden: String { text("这条记忆的内容看不到", ja: "この記憶の内容は表示できません", en: "This memory's text isn't available") }
    static var doneActionBeforeLabel: String { text("原来是", ja: "元は", en: "Was") }

    static func doneActionMemoryWhenLabel(_ change: DoneAction.MemoryChange) -> String {
        switch change {
        case .forgotten: text("作废于", ja: "無効にした日時", en: "Forgotten")
        case .updated: text("改于", ja: "直した日時", en: "Updated")
        case .saved: text("存于", ja: "覚えた日時", en: "Saved")
        }
    }

    static func doneActionTime(_ date: Date) -> String {
        date.formatted(.dateTime.hour(.twoDigits(amPM: .omitted)).minute(.twoDigits))
    }

    static func doneActionWhen(_ date: Date, now: Date) -> String {
        doneActionsDay(DoneActionDay(date, now: now)) + " " + doneActionTime(date)
    }

    static func doneActionDetail(_ detail: DoneAction.Detail) -> String {
        text(detail.zh, ja: detail.ja, en: detail.en)
    }
}
