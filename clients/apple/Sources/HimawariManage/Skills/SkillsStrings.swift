import Foundation
import HimawariCore

extension M {
    static var skillsTitle: String { text("技能", ja: "スキル", en: "Skills") }
    static var skillsYours: String { text("你的", ja: "あなたの", en: "Yours") }
    static var skillsBundled: String { text("自带", ja: "標準", en: "Built In") }
    static var skillsLoadFailed: String { text("读不到技能", ja: "スキルを読み込めません", en: "Couldn't Load Skills") }
    static var skillAdd: String { text("和 Himawari 说一个", ja: "Himawari に話して追加", en: "Tell Himawari One") }
    static var skillAddDraft: String { text("存成技能，以后这类事都这样做：", ja: "スキルとして保存して。今後こういうときは：", en: "Save this as a skill. From now on, when it comes to ") }
    static func skillEditDraft(_ title: String) -> String { text("改一下技能“\(title)”：", ja: "スキル「\(title)」を直して：", en: "Change the skill “\(title)”: ") }
    static var skillOff: String { text("已停用", ja: "オフ", en: "Off") }
    static var skillBroken: String { text("读不出来", ja: "読めません", en: "Can't Read") }
    static var skillBrokenDetail: String { text("存着的内容和存下时对不上，所以没有在用。可以换回以前的版本。", ja: "保存された内容が保存時と一致しないため、使っていません。以前のバージョンに戻せます。", en: "What's stored doesn't match what was saved, so it isn't in use. You can go back to an earlier version.") }
    static var skillEnabled: String { text("启用", ja: "使う", en: "Enabled") }
    static var skillNameInChat: String { text("用它", ja: "これを使う", en: "Use It") }
    static var skillWhen: String { text("什么时候用", ja: "使うとき", en: "When to Use It") }
    static func skillLearned(_ count: Int) -> String { text("从你这 \(count) 句话学来的", ja: "あなたの \(count) つの言葉から", en: count == 1 ? "Learned From What You Said" : "Learned From \(count) Things You Said") }
    static var skillUse: String { text("用起来怎么样", ja: "使われ方", en: "How It's Used") }
    static var skillReads: String { text("读过", ja: "読んだ回数", en: "Read") }
    static func skillReads(_ count: Int, last: Date?, now: Date) -> String {
        guard count > 0, let last else { return text("还没有", ja: "まだ", en: "Not yet") }
        let day = SystemDate.day(last, now: now)
        return text("\(count) 次，上次\(day)", ja: "\(count) 回、前回\(day)", en: count == 1 ? "Once, \(day)" : "\(count) times, last \(day)")
    }
    static var skillFullText: String { text("全文和文件", ja: "全文とファイル", en: "Full Text and Files") }
    static var skillBody: String { text("全文", ja: "全文", en: "Full Text") }
    static var skillFiles: String { text("文件", ja: "ファイル", en: "Files") }
    static var skillFileNotText: String { text("不是文字，这里看不了", ja: "テキストではないため表示できません", en: "Not text, so it can't be shown here") }
    static var skillVersions: String { text("版本", ja: "バージョン", en: "Versions") }
    static var skillVersionCurrent: String { text("在用", ja: "使用中", en: "In Use") }
    static func skillVersionReason(_ version: OwnerSkillDetail.Version, now: Date) -> String {
        let day = SystemDate.day(version.createdAt, now: now)
        guard let reason = version.reason, !reason.isEmpty else { return day }
        return "\(reason) · \(day)"
    }
    static func skillDiffTitle(_ version: Int) -> String { text("第 \(version) 版改了什么", ja: "バージョン \(version) の変更点", en: "Changes in Version \(version)") }
    static func skillReturn(_ to: SkillReturn) -> String {
        switch to {
        case .version(let version): text("换回第 \(version) 版", ja: "バージョン \(version) に戻す", en: "Go Back to Version \(version)")
        case .bundled: text("换回自带的", ja: "標準のものに戻す", en: "Go Back to the Built-In One")
        }
    }
    static var skillEdit: String { text("在对话里改", ja: "会話で直す", en: "Edit in Chat") }
    static var skillExport: String { text("导出", ja: "書き出す", en: "Export") }
    static func skillExport(_ format: OwnerSkillArchive.Format) -> String {
        switch format {
        case .skill: text("技能（zip）", ja: "スキル（zip）", en: "Skill (zip)")
        case .plugin: text("插件包（zip）", ja: "プラグイン（zip）", en: "Plugin (zip)")
        }
    }
    static var skillExportFailed: String { text("没导出来，再试一次", ja: "書き出せませんでした。もう一度", en: "Couldn't Export. Try Again") }
    static var skillDeleteWarning: String { text("删除后，这个技能和所有版本都没有了，不能恢复。只是不想用可以停用。", ja: "削除すると、このスキルとすべてのバージョンが消え、元に戻せません。使いたくないだけならオフにできます。", en: "Deleting removes this skill and all its versions for good. To just stop using it, turn it off.") }
    static var skillDeleteOverBundledWarning: String { text("删除后，你改过的所有版本都没有了，不能恢复，会用回自带的那份。", ja: "削除すると、あなたが直したすべてのバージョンが消え、元に戻せません。標準のものに戻ります。", en: "Deleting removes every version you changed for good and goes back to the built-in one.") }
    static var skillBundledNote: String { text("自带的技能，改了会存成你的版本，随时能换回来。", ja: "標準のスキルです。直すとあなたのバージョンとして保存され、いつでも戻せます。", en: "A built-in skill. Changes are saved as your version, and you can always go back.") }
    static var skillChangeFailed: String { text("没改成，再试一次", ja: "変更できませんでした。もう一度", en: "That didn't go through. Try again") }

    static func skillReason(_ action: OwnerSkill.Action, _ title: String) -> String {
        switch action {
        case .enable: text("启用技能“\(title)”", ja: "スキル「\(title)」を使う", en: "Turn on the skill “\(title)”")
        case .disable: text("停用技能“\(title)”", ja: "スキル「\(title)」をオフにする", en: "Turn off the skill “\(title)”")
        case .restore: text("换回技能“\(title)”以前的样子", ja: "スキル「\(title)」を以前のものに戻す", en: "Go back to an earlier “\(title)”")
        case .delete: text("删除技能“\(title)”", ja: "スキル「\(title)」を削除", en: "Delete the skill “\(title)”")
        }
    }
}
