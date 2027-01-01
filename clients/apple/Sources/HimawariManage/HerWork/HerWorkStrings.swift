import Foundation
import HimawariCore
import HimawariDesign

extension M {
    static var whyHide: String { text("收起", ja: "閉じる", en: "Hide") }
    static var whyTitle: String { text("为什么说这个", ja: "なぜ伝えたか", en: "Why Himawari Said This") }
    static var whyCause: String { text("起因", ja: "きっかけ", en: "What Started It") }
    static var whyJudgment: String { text("Himawari 的判断", ja: "Himawari の判断", en: "Himawari’s Reasoning") }
    static var whyYouThink: String { text("这条提醒有用吗？", ja: "この通知は役に立ちましたか？", en: "Was This Useful?") }
    static var whyLoadFailed: String { text("没读到原因，稍后再试", ja: "理由を読み込めませんでした。あとでもう一度", en: "Couldn't load the reason. Try again later") }
    static var whySaveFailed: String { text("没存上，再选一次", ja: "保存できませんでした。もう一度選んでください", en: "Couldn't save. Choose again") }
    static var whyPushed: String { text("也推送到了手机", ja: "スマホにも通知しました", en: "Also sent to your phone") }

    static func rating(_ rating: SpokenRating) -> String {
        switch rating {
        case .useful: text("有用", ja: "役に立った", en: "Useful")
        case .unneeded: text("不需要", ja: "不要だった", en: "Not Needed")
        }
    }

    static func causeKind(_ kind: SpokenExplanation.Cause.Kind) -> String {
        switch kind {
        case .mail: text("一封邮件", ja: "メール", en: "An email")
        case .reminder: text("到点的提醒", ja: "時間になったリマインダー", en: "A reminder came due")
        case .memory: text("一条新记忆", ja: "新しい記憶", en: "A new memory")
        case .timer: text("到点的定时任务", ja: "時間になったタイマー", en: "A timer came due")
        case .perception: text("Himawari 感知到的事", ja: "Himawari が感じ取ったこと", en: "Something Himawari sensed")
        case .subthread: text("后台办完的事", ja: "裏で終わった作業", en: "Background work finished")
        case .other: text("一件新事", ja: "新しい出来事", en: "Something new")
        }
    }

    static var filesTitle: String { text("照片和文件", ja: "写真とファイル", en: "Photos and Files") }
    static var tasksTitle: String { text("任务", ja: "タスク", en: "Tasks") }
    static var filesSearch: String { text("搜名字或内容", ja: "名前や内容を検索", en: "Search names and contents") }
    static var filesWorkingNote: String { text("Himawari 干活时留下的脚本和中间文件。", ja: "Himawari が作業中に残したスクリプトと途中のファイル。", en: "Scripts and in-between files Himawari left while working.") }

    static func fileSection(_ section: OwnerFile.Section) -> String {
        switch section {
        case .photos: text("照片", ja: "写真", en: "Photos")
        case .files: text("文件", ja: "ファイル", en: "Files")
        case .working: text("过程文件", ja: "作業ファイル", en: "Working Files")
        }
    }

    static func filesEmpty(_ section: OwnerFile.Section) -> String {
        switch section {
        case .photos: text("还没有照片", ja: "まだ写真はありません", en: "No Photos Yet")
        case .files: text("还没有文件", ja: "まだファイルはありません", en: "No Files Yet")
        case .working: text("还没有过程文件", ja: "まだ作業ファイルはありません", en: "No Working Files Yet")
        }
    }

    static func filesEmptyDetail(_ section: OwnerFile.Section) -> String {
        switch section {
        case .photos: text("你发的照片和 Himawari 做的图会在这里。", ja: "あなたが送った写真と Himawari が作った画像がここに表示されます。", en: "Photos you send and pictures Himawari makes show up here.")
        case .files: text("你发的附件和 Himawari 做好的文件会在这里。", ja: "あなたが送った添付ファイルと Himawari が仕上げたファイルがここに表示されます。", en: "Attachments you send and files Himawari finishes show up here.")
        case .working: filesWorkingNote
        }
    }

    static func filesFound(_ count: Int) -> String {
        guard count < OwnerFilePage.pageLimit else {
            return text("至少找到 \(count) 个", ja: "\(count) 件以上見つかりました", en: "At least \(count) found")
        }
        return text("找到 \(count) 个", ja: "\(count) 件見つかりました", en: "\(count) found")
    }

    static func photoSpoken(_ file: OwnerFile) -> String {
        "\(file.shownName), \(SystemDate.dayAndTime(file.createdAt))"
    }

    static var fileInfo: String { text("文件信息", ja: "ファイル情報", en: "File Info") }
    static func fileSpoken(_ path: String) -> String { text("文件 \(path)", ja: "ファイル \(path)", en: "File \(path)") }
    static var fileName: String { text("文件名", ja: "ファイル名", en: "File Name") }
    static var fileMaker: String { text("谁做的", ja: "作成者", en: "Made By") }
    static var fileUpdated: String { text("更新于", ja: "更新日時", en: "Updated") }

    static func fileMaker(_ origin: OwnerFile.Origin) -> String {
        switch origin {
        case .generated: "Himawari"
        case .uploaded: text("你发来的", ja: "あなたが送信", en: "Sent by You")
        }
    }

    static var filesLoadFailed: String { text("没读到文件，下拉再试一次", ja: "ファイルを読み込めませんでした。引っ張って再試行", en: "Couldn't load files. Pull to try again") }
    static var filesOpenFailed: String { text("没打开这个文件", ja: "このファイルを開けませんでした", en: "Couldn't open this file") }
    static var fileOpen: String { text("打开", ja: "開く", en: "Open") }
    static var fileSaveTo: String { text("存到…", ja: "保存先を選ぶ…", en: "Save To…") }
    static var filesShowInChat: String { text("在对话里看", ja: "会話で見る", en: "Show in Chat") }
    static var filesSaveFailed: String { text("没存成，换个位置再试", ja: "保存できませんでした。別の場所でもう一度", en: "Couldn't save the file. Try another location") }
    static var filesShare: String { text("分享", ja: "共有", en: "Share") }
    static var filesFindInChat: String { text("在对话里找到它", ja: "会話で探す", en: "Find in Chat") }
    static var filesDeleted: String { text("已删除", ja: "削除済み", en: "Deleted") }
    static var filesLoadMore: String { text("再看更早的", ja: "さらに前を表示", en: "Show Older") }

    static var fileVersionsAndChanges: String { text("版本和改动", ja: "バージョンと変更", en: "Versions and Changes") }
    static func fileVersionsOf(_ name: String) -> String { text("\(name) 的各个版本", ja: "\(name) の各バージョン", en: "Versions of \(name)") }
    static var fileVersionsHint: String { text("点一个版本，看它比上一版改了什么", ja: "バージョンをタップすると、前の版からの変更が見られます", en: "Tap a version to see what changed from the one before") }
    static var fileVersionFirst: String { text("最早的版本", ja: "最初の版", en: "First Version") }
    static var fileVersionsLoadFailed: String { text("没读到版本，稍后再试", ja: "バージョンを読み込めませんでした。あとでもう一度", en: "Couldn't load versions. Try again later") }
    static var diffScopeRound: String { text("这一轮改了什么", ja: "今回の変更", en: "This Round") }
    static var diffScopeEarliest: String { text("和最早一版比", ja: "最初の版と比べる", en: "Since First Version") }
    static var diffScope: String { text("比较范围", ja: "比較の範囲", en: "Compare") }
    static var diffBefore: String { text("改前", ja: "変更前", en: "Before") }
    static var diffAfter: String { text("改后", ja: "変更後", en: "After") }
    static var diffOpenBefore: String { text("打开改前", ja: "変更前を開く", en: "Open Before") }
    static var diffOpenAfter: String { text("打开改后", ja: "変更後を開く", en: "Open After") }
    static var diffNoLines: String { text("这类文件不能逐行比", ja: "このファイルは行ごとに比べられません", en: "This File Can't Be Compared Line by Line") }
    static var diffTooLarge: String { text("文件太大，没法逐行比", ja: "ファイルが大きすぎて行ごとに比べられません", en: "Too Large to Compare Line by Line") }
    static var diffUnavailable: String { text("这两版的内容读不到了", ja: "この 2 つの版の内容を読み込めません", en: "These Versions Can't Be Read") }
    static var diffLoadFailed: String { text("没读到改动，稍后再试", ja: "変更を読み込めませんでした。あとでもう一度", en: "Couldn't load the changes. Try again later") }
    static var diffNothing: String { text("这两版内容一样", ja: "2 つの版は同じ内容です", en: "No Differences") }

    static func fileVersion(_ number: Int) -> String {
        text("第 \(number) 版", ja: "第 \(number) 版", en: "Version \(number)")
    }

    static var heldViewChanges: String { text("看改动", ja: "変更を見る", en: "View Changes") }
    static var heldOpenCurrent: String { text("打开现在的文件", ja: "今のファイルを開く", en: "Open Current File") }

    static var heldKeepAll: String { text("不删", ja: "削除しない", en: "Keep") }
    static var heldNonePicked: String { text("没选", ja: "未選択", en: "None Selected") }
    static var heldKept: String { text("留下", ja: "残す", en: "Keeping") }

    static func heldDelete(_ count: Int) -> String {
        text("删掉 \(count) 个", ja: "\(count) 件を削除", en: "Delete \(count)")
    }

    static func heldDeleteFile(_ name: String) -> String {
        text("删掉 \(name)", ja: "\(name) を削除", en: "Delete \(name)")
    }

    static func heldView(_ name: String) -> String {
        text("看 \(name)", ja: "\(name) を見る", en: "View \(name)")
    }

    static func heldFrom(_ file: OwnerFile) -> String {
        let day = SystemDate.day(file.createdAt)
        return switch file.origin {
        case .generated: text("\(day)做的", ja: "\(day)に作成", en: "Made \(day)")
        case .uploaded: text("\(day)发来的", ja: "\(day)に受信", en: "Sent \(day)")
        }
    }

    static func heldRecovery(_ recovery: HeldDeletion.Recovery) -> String {
        let all = text("删了也能找回：在“做过的事”里点撤回。", ja: "削除しても「やったこと」の取り消しで元に戻せます。", en: "You can get them back: undo it in Things Done.")
        switch recovery {
        case .all: return all
        case .none(let names): return heldLost(names)
        case .some(let names):
            return heldLost(names) + text("其余的删了也能找回：在“做过的事”里点撤回。", ja: "ほかは「やったこと」の取り消しで元に戻せます。", en: " You can get the others back: undo it in Things Done.")
        }
    }

    private static func heldLost(_ names: [String]) -> String {
        let list = names.joined(separator: text("、", ja: "、", en: ", "))
        return text("没有存副本，删了找不回：\(list)。", ja: "コピーがないため元に戻せません：\(list)。", en: "No copy is kept, so this can't be undone: \(list).")
    }

    static func heldState(_ change: HeldFileChange) -> String {
        switch change.state {
        case "pending": text("还没改，你同意了才改", ja: "まだ変更していません。同意すると変更します", en: "Not changed yet. It happens only if you agree")
        case "applied": text("你同意了，已经改好", ja: "同意により変更しました", en: "Changed after you agreed")
        case "changed": text("文件后来被改过，这次改动没收进", ja: "その後ファイルが変わったため、この変更は反映していません", en: "The file changed since, so this change wasn't applied")
        case "replaced": text("有更新的改动替代了它", ja: "新しい変更に置き換わりました", en: "Replaced by a newer change")
        case "expired": text("过期没答，文件没动", ja: "期限切れのため、ファイルはそのままです", en: "Expired without an answer. The file wasn't touched")
        default: text("你没同意，文件没动", ja: "同意しなかったため、ファイルはそのままです", en: "You didn't agree. The file wasn't touched")
        }
    }

    static func heldFileState(_ file: HeldFile) -> String {
        switch file.state {
        case "pending": text("还没答", ja: "未回答", en: "Not answered yet")
        case "applied": text("删掉了", ja: "削除しました", en: "Deleted")
        case "changed": text("后来被改过，没删", ja: "その後変更されたため、削除していません", en: "Changed since, so it wasn't deleted")
        default: text("没删", ja: "削除していません", en: "Not deleted")
        }
    }

    static func diffCounts(added: Int, removed: Int) -> String {
        "+\(added) \u{2212}\(removed)"
    }

    static func diffCountsSpoken(added: Int, removed: Int) -> String {
        text("加了 \(added) 行，删了 \(removed) 行", ja: "\(added) 行追加、\(removed) 行削除", en: "\(added) lines added, \(removed) lines removed")
    }

    static func diffFolded(_ count: Int) -> String {
        text("省略 \(count) 行没变的", ja: "変更のない \(count) 行を省略", en: "\(count) unchanged lines")
    }

    static func diffChangedAt(_ date: Date, now: Date = Date()) -> String {
        let calendar = Calendar.current
        let time = date.formatted(.dateTime.hour().minute())
        let when: String
        if calendar.isDate(date, inSameDayAs: now) {
            when = text("今天 \(time)", ja: "今日 \(time)", en: "Today \(time)")
        } else if let yesterday = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(date, inSameDayAs: yesterday) {
            when = text("昨天 \(time)", ja: "昨日 \(time)", en: "Yesterday \(time)")
        } else {
            when = date.formatted(.dateTime.month().day().hour().minute())
        }
        return text("\(when) 改的", ja: "\(when) に変更", en: "Changed \(when)")
    }

    static func diffSizes(before: Int, after: Int) -> String {
        let style = ByteCountFormatStyle(style: .file)
        let old = Int64(before).formatted(style)
        let new = Int64(after).formatted(style)
        return text("改前 \(old)，改后 \(new)。可以分别打开两版看。", ja: "変更前 \(old)、変更後 \(new)。それぞれ開いて見られます。", en: "Before \(old), after \(new). You can open each version.")
    }

    static func diffLineSpoken(_ line: OwnerFileDiff.Line) -> String {
        let content = line.text.isEmpty ? text("空行", ja: "空行", en: "blank line") : line.text
        switch line.change {
        case .added: return text("加上第 \(line.newNumber ?? 0) 行：\(content)", ja: "\(line.newNumber ?? 0) 行目を追加：\(content)", en: "Added line \(line.newNumber ?? 0): \(content)")
        case .removed: return text("删掉第 \(line.oldNumber ?? 0) 行：\(content)", ja: "\(line.oldNumber ?? 0) 行目を削除：\(content)", en: "Removed line \(line.oldNumber ?? 0): \(content)")
        case .context: return text("第 \(line.newNumber ?? 0) 行没变：\(content)", ja: "\(line.newNumber ?? 0) 行目は変更なし：\(content)", en: "Line \(line.newNumber ?? 0) unchanged: \(content)")
        }
    }

    static func fileKind(_ file: OwnerFile) -> String {
        switch file.kind {
        case .document: text("文档", ja: "文書", en: "Document")
        case .data: text("表格", ja: "表", en: "Spreadsheet")
        case .image: text("图片", ja: "画像", en: "Image")
        case .web: text("网页", ja: "ウェブページ", en: "Web Page")
        case .code: text("代码", ja: "コード", en: "Code")
        case .pdf: "PDF"
        case .other: FileType.label(forName: file.name) ?? text("文件", ja: "ファイル", en: "File")
        }
    }
}
