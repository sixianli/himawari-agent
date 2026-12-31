import Foundation
import HimawariCore

extension M {
    static var owedTitle: String { text("欠着的事", ja: "まだできていないこと", en: "Still Owed to You") }

    static func owedReadyCount(_ count: Int) -> String {
        text("\(count) 件能办了", ja: "\(count) 件できるようになりました", en: "\(count) ready")
    }

    static var owedNeedsAbility: String { text("还差本事，办不到", ja: "まだできないこと", en: "Can't Do Yet") }

    static func owedNowReady(_ missing: String) -> String {
        text("当时差\(missing)，现在能办了", ja: "足りなかったもの（\(missing)）がそろい、できるようになりました", en: "This was missing before: \(missing). It can be done now")
    }

    static var owedReadyGroup: String { text("能办了，等你说", ja: "できるようになりました。返事待ち", en: "Ready, waiting for you") }

    static var owedWaitGroup: String { text("在等", ja: "復旧待ち", en: "Waiting") }

    static func owedWaitUntil(_ tool: String, _ until: String) -> String {
        text("等\(tool)恢复 · 到\(until)", ja: "\(tool)の復旧待ち · \(until)まで", en: "Waiting for this to work again: \(tool) · Until \(until)")
    }

    static func owedMissing(_ missing: String) -> String {
        text("差：\(missing)", ja: "足りないもの：\(missing)", en: "Missing: \(missing)")
    }

    static func owedRequested(_ count: Int) -> String {
        text("要过 \(count) 次", ja: "\(count) 回頼みました", en: count == 1 ? "Asked once" : "Asked \(count) times")
    }

    static var owedPastTitle: String { text("办成的和不要的", ja: "できたもの・不要なもの", en: "Done and Dropped") }
    static var owedPastEmpty: String { text("还没有", ja: "まだありません", en: "Nothing Yet") }
    static var owedEmpty: String { text("现在没有欠着的事", ja: "いまはありません", en: "Nothing Owed Right Now") }
    static var owedLoadFailed: String { text("读不到欠着的事", ja: "読み込めません", en: "Couldn't Load") }
    static var owedChangeFailed: String { text("没改成，再试一次", ja: "変更できませんでした。もう一度お試しください", en: "That didn't go through. Try again.") }

    static var owedMissingLabel: String { text("差", ja: "足りないもの", en: "Missing") }
    static var owedWasMissingLabel: String { text("那时差", ja: "当時足りなかったもの", en: "Was missing") }
    static var owedProgressLabel: String { text("做到哪了", ja: "進み具合", en: "Got as far as") }
    static var owedSaidLabel: String { text("你说的", ja: "あなたの言葉", en: "What you said") }
    static func owedTapped(_ option: String) -> String {
        text("你选了：\(option)", ja: "選んだ項目：\(option)", en: "You chose: \(option)")
    }

    static var owedNoteLabel: String { text("为什么", ja: "理由", en: "Why") }
    static var owedNowLabel: String { text("现在", ja: "いま", en: "Now") }
    static var owedOpensMessage: String { text("回到这句话", ja: "この発言を開く", en: "Opens this message") }
    static var owedMessageGone: String { text("这句话读不到了", ja: "この発言は読めません", en: "This message can't be read") }

    static var owedDrop: String { text("不要了", ja: "もういい", en: "Never Mind") }
    static var owedPutBack: String { text("放回去", ja: "元に戻す", en: "Put Back") }

    static func owedStatus(_ status: OwedThing.Status) -> String {
        switch status {
        case .owed: text("欠着", ja: "まだできていません", en: "Still owed")
        case .asked: text("能办了", ja: "できるようになりました", en: "Ready")
        case .doing: text("在办", ja: "対応中", en: "In progress")
        case .done: text("办成了", ja: "できました", en: "Done")
        case .dropped: text("不要了", ja: "不要", en: "Dropped")
        case .outdated: text("过时了", ja: "時期を過ぎました", en: "Out of date")
        }
    }
}
