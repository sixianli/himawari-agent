import Foundation
import HimawariCore

extension M {
    static func deleteRounds(_ count: Int) -> String {
        count == 1
            ? text("删除这一轮聊天", ja: "このやりとりを削除", en: "Delete This Exchange")
            : text("删除这 \(count) 轮聊天", ja: "この \(count) 件のやりとりを削除", en: "Delete These \(count) Exchanges")
    }
    static func deleteDays(_ dates: [String]) -> String {
        guard dates.count == 1, let day = dates.first.flatMap(ChatDaysStore.date) else {
            return text("删除这 \(dates.count) 天的聊天", ja: "この \(dates.count) 日分のチャットを削除", en: "Delete These \(dates.count) Days of Chat")
        }
        let name = SystemDate.day(day)
        return text("删除\(name)的聊天", ja: "\(name)のチャットを削除", en: "Delete Chat from \(name)")
    }
    static var deleteChatsTitle: String { text("删除聊天", ja: "チャットを削除", en: "Delete Chats") }
    static func deleteDayCount(_ count: Int) -> String {
        count == 0
            ? deletionConfirm
            : text("删除 \(count) 天", ja: "\(count) 日分を削除", en: "Delete \(count) \(count == 1 ? "Day" : "Days")")
    }
    static var chooseAllDays: String { text("全选", ja: "すべて選択", en: "Select All") }
    static var chooseNoDays: String { text("取消全选", ja: "選択を解除", en: "Deselect All") }
    static var noChatsLeft: String { text("没有聊天了", ja: "チャットはありません", en: "No chats left") }
    static var chatDaysUnreachable: String { text("读不到聊天的日子", ja: "チャットの日付を読み込めません", en: "Can't load your chat days") }
    static func forgetToo(_ count: Int) -> String {
        text("一起忘掉 \(count) 条记忆", ja: "記憶 \(count) 件もいっしょに忘れる", en: "Also forget \(count) \(count == 1 ? "memory" : "memories")")
    }
    static func deleteFilesToo(_ count: Int) -> String {
        text("一起删 \(count) 个文件", ja: "ファイル \(count) 件もいっしょに削除", en: "Also delete \(count) \(count == 1 ? "file" : "files")")
    }
    static func mentionedLater(_ count: Int) -> String {
        text("后面还有 \(count) 处说到同一件事", ja: "この後にも同じ話が \(count) 件あります", en: "\(count) later \(count == 1 ? "mention" : "mentions") of the same thing")
    }
    static var lookingForMentions: String { text("在找后面有没有又说到同一件事", ja: "この後に同じ話がないか探しています", en: "Looking for later mentions") }
    static var mentionsUnreachable: String { text("没查成后面有没有又说到同一件事", ja: "この後に同じ話があるか確認できませんでした", en: "Couldn't check for later mentions") }
    static var lookAgain: String { text("再查一次", ja: "もう一度探す", en: "Check Again") }
    static var deletionNotCounted: String { text("没算出会一起删掉什么，请再试一次。", ja: "いっしょに削除されるものを確認できませんでした。もう一度お試しください。", en: "Couldn't work out what else goes with it. Try again.") }
    static func deletionKeeps(_ kept: [ChatDeletionPreview.Kept]) -> String? {
        let rules = kept.count { $0.kind == "rule" }
        let projects = kept.count { $0.kind == "project" }
        let timers = kept.count - rules - projects
        let parts = [
            timers > 0 ? text("\(timers) 个已经建好的提醒", ja: "設定済みのリマインダー \(timers) 件", en: "\(timers) \(timers == 1 ? "reminder" : "reminders") already set up") : nil,
            rules > 0 ? text("\(rules) 条规则", ja: "ルール \(rules) 件", en: "\(rules) \(rules == 1 ? "rule" : "rules")") : nil,
            projects > 0 ? text("\(projects) 个项目", ja: "プロジェクト \(projects) 件", en: "\(projects) \(projects == 1 ? "project" : "projects")") : nil,
        ].compactMap { $0 }
        guard !parts.isEmpty else { return nil }
        return text("\(parts.joined(separator: "、"))会留着。", ja: "\(parts.joined(separator: "、"))は残ります。", en: "\(parts.joined(separator: " and ")) will stay.")
    }
    static func deletionRestorable(_ days: Int) -> String {
        text("\(days) 天内可以从回收站放回。", ja: "\(days) 日以内ならごみ箱から戻せます。", en: "You can put it back from Trash within \(days) days.")
    }
    static var sentenceGap: String { text("", ja: "", en: " ") }
    static var deletionStopsFirst: String {
        text("Himawari 正在做这一轮，删除会先让它停下。", ja: "Himawari はこのやりとりの作業中です。削除すると先に止まります。", en: "Himawari is still working on this. Deleting stops it first.")
    }
    static var deletionChooseMore: String { text("多选几轮", ja: "ほかも選ぶ", en: "Select More") }
    static var deletionConfirm: String { text("删除", ja: "削除", en: "Delete") }
    static var deletionCancel: String { text("取消", ja: "キャンセル", en: "Cancel") }
    static var deletionUnreachable: String { text("读不到这几轮的内容", ja: "このやりとりを読み込めません", en: "Can't load this exchange") }
    static var deletionGone: String { text("这几轮已经删掉了", ja: "このやりとりはもう削除されています", en: "This has already been deleted") }
    static var deletionFailed: String { text("没删成，请再试一次。", ja: "削除できませんでした。もう一度お試しください。", en: "It wasn't deleted. Try again.") }
    static var deletionStillRunning: String {
        text("这一轮还没停下来，过一会儿再删。", ja: "まだ止まっていません。少し待ってから削除してください。", en: "It hasn't stopped yet. Try again in a moment.")
    }

    static var chatTrashEmpty: String { text("回收站是空的", ja: "ごみ箱は空です", en: "Trash is empty") }
    static var chatTrashUnreachable: String { text("读不到回收站", ja: "ごみ箱を読み込めません", en: "Can't load Trash") }
    static func trashedChat(_ chat: TrashedChat, now: Date) -> String {
        let first = Timestamp.parse(chat.saidFrom)
        let last = Timestamp.parse(chat.saidUntil)
        let from = first.map { SystemDate.day($0, now: now) }
        let until = last.map { SystemDate.day($0, now: now) }
        let days = [from, until].compactMap { $0 }.reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }.joined(separator: "–")
        return text(
            "\(days)的 \(chat.rounds) 轮",
            ja: "\(days) の \(chat.rounds) 件",
            en: "\(days), \(chat.rounds) \(chat.rounds == 1 ? "exchange" : "exchanges")"
        )
    }
    static func deletedAt(_ time: String) -> String {
        text("\(time)删的", ja: "\(time) に削除", en: "Deleted \(time)")
    }
    static func daysLeft(_ days: Int) -> String {
        text("还剩 \(days) 天", ja: "残り \(days) 日", en: "\(days) \(days == 1 ? "day" : "days") left")
    }
    static let backupKeepDays = 30
    static func purgedAfter(_ days: Int) -> String {
        text("\(days) 天后彻底删除，备份里最多再留 \(backupKeepDays) 天。", ja: "\(days) 日後に完全に削除されます。バックアップには最長であと \(backupKeepDays) 日残ります。", en: "Deleted for good in \(days) \(days == 1 ? "day" : "days"). Backups keep it for up to \(backupKeepDays) more days.")
    }
    static var trashedChatRow: String { text("聊天", ja: "チャット", en: "Chat") }
    static func trashedRounds(_ count: Int) -> String { text("\(count) 轮", ja: "\(count) 件", en: "\(count) \(count == 1 ? "exchange" : "exchanges")") }
    static func trashedMemories(_ count: Int) -> String { text("\(count) 条", ja: "\(count) 件", en: "\(count)") }
    static var trashedFilesRow: String { text("文件", ja: "ファイル", en: "Files") }
    static func trashedFiles(_ count: Int) -> String { text("\(count) 个", ja: "\(count) 件", en: "\(count)") }
    static var putBack: String { text("放回", ja: "戻す", en: "Put Back") }
    static var purgeNow: String { text("现在彻底删除", ja: "今すぐ完全に削除", en: "Delete for Good Now") }
}
