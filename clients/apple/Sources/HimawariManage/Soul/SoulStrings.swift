import Foundation
import HimawariCore

extension M {
    static var soulTitle: String { "Soul" }
    static var soulLoadFailed: String { text("读不到 Soul", ja: "Soul を読み込めません", en: "Couldn't Load Soul") }
    static var soulProposal: String { text("它想改一句", ja: "変更の提案があります", en: "It Suggests a Change") }
    static var soulLimits: String { text("花钱、发信、删东西照样先问你，写在这里也不会变。", ja: "お金を使う、メールを送る、削除する前には、ここに何を書いても必ず確認します。", en: "Spending, sending, and deleting still ask you first, whatever you write here.") }
    static var soulEdit: String { text("编辑", ja: "編集", en: "Edit") }
    static var soulLeave: String { text("刚写的不要了？", ja: "入力した内容を破棄しますか？", en: "Discard What You Wrote?") }
    static var soulLeaveDrop: String { text("不要了", ja: "破棄", en: "Discard") }
    static var soulEditTitle: String { text("编辑 Soul", ja: "Soul を編集", en: "Edit Soul") }
    static func soulCount(_ draft: SoulDraft) -> String {
        draft.over > 0
            ? text("多了 \(draft.over) 字，删掉一些才能存", ja: "\(draft.over) 文字多いため保存できません", en: "\(draft.over) characters over. Trim it to save")
            : text("\(draft.count) / \(draft.maximumCharacters) 字", ja: "\(draft.count) / \(draft.maximumCharacters) 文字", en: "\(draft.count) / \(draft.maximumCharacters) characters")
    }
    static var soulSaveFailed: String { text("没存上，再试一次", ja: "保存できませんでした。もう一度", en: "Couldn't Save. Try Again") }
    static var soulChangedElsewhere: String { text("Soul 刚在别处改过", ja: "Soul は別の場所で変更されました", en: "Soul Was Just Changed Elsewhere") }
    static var soulChangedElsewhereDetail: String { text("你写的还在。现在存会盖掉那次改动，旧的那版在“版本”里能找到。", ja: "入力した内容は残っています。今保存するとその変更を上書きします。前の内容は「バージョン」で見られます。", en: "What you wrote is still here. Saving now replaces that change; the earlier text stays in Versions.") }
    static var soulVersions: String { text("版本", ja: "バージョン", en: "Versions") }
    static func soulVersionHow(_ version: SoulVersion) -> String {
        switch version.source {
        case .factory: text("出厂", ja: "最初の内容", en: "Original")
        case .ownerEdit: text("你改的", ja: "あなたが編集", en: "You edited it")
        case .chat: text("你在聊天里说的", ja: "チャットであなたが指示", en: "You asked in chat")
        case .proposal: text("它提议，你同意的", ja: "提案にあなたが同意", en: "Himawari suggested, you agreed")
        case .restored: version.restoredFrom.map { text("换回第 \($0) 版", ja: "バージョン \($0) に戻した", en: "Went back to version \($0)") } ?? text("换回以前的", ja: "以前の内容に戻した", en: "Went back to an earlier version")
        }
    }
    static func soulVersionLine(_ version: SoulVersion, now: Date) -> String {
        "\(soulVersionHow(version)) · \(SystemDate.dayAndTime(version.createdAt, now: now))"
    }
    static var soulVersionChanges: String { text("改了什么", ja: "変更点", en: "What Changed") }
    static var soulVersionQuotes: String { text("凭你说过的", ja: "根拠になったあなたの言葉", en: "Based on What You Said") }
    static var soulVersionText: String { text("全文", ja: "全文", en: "Full Text") }
    static var soulVersionReturn: String { text("换回这一版", ja: "このバージョンに戻す", en: "Go Back to This Version") }
    static var soulReturnFailed: String { text("没换回来，再试一次", ja: "戻せませんでした。もう一度", en: "Couldn't Go Back. Try Again") }

    static func soulChangeReason(_ edit: SoulEdit) -> String {
        switch edit {
        case .text: text("改 Himawari 的 Soul", ja: "Himawari の Soul を変更", en: "Change Himawari's Soul")
        case .version(let version): text("把 Soul 换回第 \(version) 版", ja: "Soul をバージョン \(version) に戻す", en: "Go back to Soul version \(version)")
        }
    }
}
