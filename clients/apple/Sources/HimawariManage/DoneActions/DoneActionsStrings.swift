import Foundation
import HimawariCore

extension M {
    static var doneActionsTitle: String { text("做过的事", ja: "やったこと", en: "What Himawari Did") }

    static var paymentsGroup: String { text("付款", ja: "支払い", en: "Payments") }
    static var paymentsTitle: String { text("付过的", ja: "支払ったもの", en: "Payments Made") }
    static var paymentsFootnote: String {
        text(
            "用的是店里存着的卡，不用在这里加。Himawari 没有你的卡号。",
            ja: "お店に登録済みのカードを使うので、ここで追加する必要はありません。Himawari はカード番号を持っていません。",
            en: "Himawari uses the card saved at the shop, so there's nothing to add here. It never has your card number."
        )
    }
    static func paymentStatus(_ entry: DoneAction) -> String? {
        entry.state == .unknown
            ? text("可能付了，还没确认", ja: "支払い済みか未確認", en: "May have been paid, not confirmed yet")
            : doneActionListStatus(entry)
    }
    static var doneActionsLoadFailed: String { text("读不到做过的事", ja: "読み込めません", en: "Couldn't Load") }
    static var doneActionsEmpty: String { text("还没有做过的事", ja: "まだ記録はありません", en: "Nothing Yet") }
    static var doneActionsLoadMore: String { text("再往前看", ja: "さらに前を見る", en: "Show earlier") }

    static var doneActionsHoldLabel: String { text("发出前等几秒", ja: "送る前に待つ秒数", en: "Wait before sending") }
    static func doneActionsSeconds(_ seconds: Int) -> String { text("\(seconds) 秒", ja: "\(seconds) 秒", en: "\(seconds)s") }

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
        case .changed: return text("撤不回：它后来又改过", ja: "取り消せません：あとで変更されています", en: "Can't undo: it was changed later")
        case .gone: return text("撤不回：它已经不在了", ja: "取り消せません：もうありません", en: "Can't undo: it's already gone")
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
            return entry.file != nil || entry.memoryChange != nil
                ? text("它在这之后又有改动，现在撤会把后来的改动一起盖掉。后来的改动要是也在“做过的事”里，先撤那些，再撤这次。", ja: "このあとにも変更があり、いま取り消すとその変更まで上書きします。あとの変更も「やったこと」にあれば、そちらを先に取り消してから、これを取り消してください。", en: "It was changed again after this, and undoing now would overwrite that. If the later changes are in this list too, undo those first, then this one.")
                : text("它在这之后又有改动，现在撤会把后来的改动一起盖掉。要改就去原来的地方直接改。", ja: "このあとにも変更があり、いま取り消すとその変更まで上書きします。元の場所で直接変えてください。", en: "It was changed again after this, and undoing now would overwrite that. Change it where it lives instead.")
        case .gone:
            return text("它已经被删掉或不在了，没什么可撤的。", ja: "すでに削除されたかなくなっているので、取り消すものがありません。", en: "It was already removed, so there's nothing to undo.")
        case .failed:
            return text("撤回时出了错，原来的样子没动。可以过一会儿再试，或者在主对话里让 Himawari 处理。", ja: "取り消し中にエラーが起き、元の状態は変わっていません。少し待って再試行するか、メインの会話で Himawari に頼んでください。", en: "Something went wrong while undoing, and nothing was changed. Try again later, or ask Himawari in the main chat.")
        case .none where entry.state == .done:
            return text("这件事做了就收不回来。下次想留反悔的时间，可以在“设置”的“不用再问”里调长发出前等的秒数。", ja: "これは実行すると元に戻せません。考え直す時間がほしいときは、「設定」の「もう聞かないこと」で送る前に待つ秒数を長くできます。", en: "Once done, this can't be taken back. To leave time to change your mind, raise the wait before sending under Don't Ask Again in Settings.")
        default:
            return nil
        }
    }

    static var doneActionTryNote: String {
        text("没有现成的撤回：Himawari 先写出补救办法，你同意了才做。", ja: "用意された取り消しはありません。直し方を見せ、同意してから実行します。", en: "No built-in undo. Himawari shows how it would fix this and waits for your OK.")
    }

    static var doneActionTried: String {
        text("交给 Himawari 了：它会在主对话里发一张卡，写清要怎么补救，你同意了才做。", ja: "Himawari に頼みました。直し方をメインの会話のカードで見せ、同意してから実行します。", en: "Handed to Himawari. It will post a card in the main chat showing how it plans to fix this; nothing happens until you agree.")
    }

    static var doneActionUndo: String { text("撤回", ja: "取り消す", en: "Undo") }
    static var doneActionFileUndo: String { text("撤回这个文件（回到改之前）", ja: "このファイルを元に戻す（変更前に戻す）", en: "Undo This File (Back to Before)") }
    static var noteUndoCreated: String { text("撤回会删掉这个新建的文件，保存的副本仍能在“照片和文件”里找到。", ja: "取り消すとこの新しいファイルは削除されます。保存したコピーは「写真とファイル」で開けます。", en: "Undoing deletes this new file. Its saved copy stays in Photos and Files.") }
    static var noteUndoModified: String { text("撤回会把文件恢复成这一轮之前的样子。", ja: "取り消すとファイルはこの回の前の状態に戻ります。", en: "Undoing puts the file back the way it was before this round.") }
    static var doneActionTry: String { text("试着撤回", ja: "取り消しを試す", en: "Try to undo") }
    static var doneActionChangeFailed: String { text("没撤成，再试一次", ja: "できませんでした。もう一度", en: "That didn't go through. Try again") }
    static var doneActionContentLabel: String { text("内容", ja: "内容", en: "Content") }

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

    static var doneActionWhy: String { text("能撤回的事 Himawari 直接做，不先问。", ja: "取り消せることは、Himawari が先に聞かずに行います。", en: "Himawari does things that can be undone without asking first.") }
    static var doneActionMemoryHidden: String { text("这条记忆的内容看不到", ja: "この記憶の内容は表示できません", en: "This memory's text isn't available") }
    static var doneActionBeforeLabel: String { text("原来是", ja: "元は", en: "Was") }

    static func doneActionTime(_ date: Date) -> String {
        date.formatted(date: .omitted, time: .shortened)
    }

    static func doneActionWhen(_ date: Date, now: Date) -> String {
        SystemDate.dayAndTime(date, now: now)
    }

    static func doneActionDetail(_ detail: DoneAction.Detail) -> String {
        text(detail.zh, ja: detail.ja, en: detail.en)
    }

    static var doneActionGrantLabel: String { text("凭什么做", ja: "根拠", en: "Allowed by") }
    static var doneActionWhyGroup: String { text("为什么", ja: "なぜ", en: "Why") }

    static func doneActionName(_ entry: DoneAction) -> String {
        entry.name.map { doneActionDetail($0) } ?? entry.title ?? doneActionDetail(entry.detail)
    }

    static func doneActionThingText(_ entry: DoneAction) -> String {
        let named = entry.title ?? doneActionDetail(entry.detail)
        if entry.structuredPreview != nil { return named }
        return entry.thing.map { doneActionDetail($0.text) } ?? named
    }

    static func doneActionUndoLabel(_ entry: DoneAction) -> String {
        entry.undoAction.map { doneActionDetail($0.label) } ?? doneActionUndo
    }

    static func doneActionUndoneText(_ entry: DoneAction) -> String {
        entry.undoAction.map { doneActionDetail($0.done) } ?? doneActionState(entry)
    }

    static func doneActionFactTime(_ date: Date, now: Date = Date(), calendar: Calendar = .current, locale: Locale = .autoupdatingCurrent) -> String {
        SystemDate.dayAndTime(date, now: now, calendar: calendar, locale: locale)
    }

    static func doneActionFactValue(_ fact: DoneAction.Fact) -> String {
        fact.value.map { doneActionDetail($0) } ?? fact.at.map { doneActionFactTime($0) } ?? ""
    }

    static func doneActionListStatus(_ entry: DoneAction) -> String? {
        let settled: [DoneAction.Undo] = [.available, .attempt, .none]
        guard entry.state == .done, settled.contains(entry.undo) else { return doneActionState(entry) }
        guard entry.thing?.live != false, let fact = entry.thing?.facts.first(where: { $0.at != nil }) else { return nil }
        return doneActionDetail(fact.label) + " " + doneActionFactValue(fact)
    }
}
