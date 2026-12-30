import Foundation
import HimawariCore

extension M {
    static var skillsTitle: String { text("技能", ja: "スキル", en: "Skills") }
    static var skillsYours: String { text("你的", ja: "あなたの", en: "Yours") }
    static var skillsBundled: String { text("自带", ja: "標準", en: "Built In") }
    static var skillsEmpty: String { text("还没有技能", ja: "スキルはまだありません", en: "No Skills Yet") }
    static var skillsLoadFailed: String { text("读不到技能", ja: "スキルを読み込めません", en: "Couldn't Load Skills") }
    static var skillAdd: String { text("和 Himawari 说一个", ja: "Himawari に話して追加", en: "Tell Himawari One") }
    static var skillAddMenu: String { text("添加技能", ja: "スキルを追加", en: "Add a Skill") }
    static var skillInstall: String { text("装技能或插件包", ja: "スキルやプラグインを入れる", en: "Install a Skill or Plugin") }
    static func skillImportTitle(_ package: SkillImportPreview.Package?) -> String {
        guard let package, package.format != .skill else { return text("装技能", ja: "スキルを入れる", en: "Install Skill") }
        return text("装插件包", ja: "プラグインを入れる", en: "Install Plugin")
    }
    static func skillImportInside(_ count: Int) -> String { text("里面有 \(count) 个技能", ja: "スキル \(count) 個", en: count == 1 ? "1 Skill Inside" : "\(count) Skills Inside") }
    static func skillImportState(_ skill: SkillImportPreview.Skill) -> String? {
        switch skill.state {
        case .new: nil
        case .changed: text("会换掉现在的“\(skill.replaces ?? skill.title)”，点开看改了什么", ja: "今の「\(skill.replaces ?? skill.title)」と入れ替わります。変更点を見られます", en: "Replaces your “\(skill.replaces ?? skill.title)”. Open to see what changes")
        case .same: text("已经装着，没有变", ja: "導入済み、変更なし", en: "Already installed, no changes")
        }
    }
    static var skillImportConnections: String { text("要连的应用", ja: "つなぐアプリ", en: "Apps to Connect") }
    static var skillImportConnectLater: String { text("装好以后你自己登录", ja: "入れたあとで自分でログイン", en: "You sign in yourself after installing") }
    static var skillImportConnect: String { text("去连接", ja: "つなぐ", en: "Connect") }
    static var skillImportLeftOut: String { text("不装", ja: "入れないもの", en: "Not Installed") }
    static func skillImportLeftOut(_ item: SkillImportPreview.LeftOut) -> String {
        let count = item.count
        return switch item.kind {
        case .automaticCommand: text("\(count) 条自动运行的命令", ja: "自動で動くコマンド \(count) 件", en: count == 1 ? "1 command that runs by itself" : "\(count) commands that run by themselves")
        case .command: text("\(count) 个斜杠命令", ja: "スラッシュコマンド \(count) 件", en: count == 1 ? "1 slash command" : "\(count) slash commands")
        case .agent: text("\(count) 个另外的助手", ja: "別のアシスタント \(count) 件", en: count == 1 ? "1 separate assistant" : "\(count) separate assistants")
        case .interface: text("\(count) 处对界面的改动", ja: "画面の変更 \(count) 件", en: count == 1 ? "1 change to the interface" : "\(count) changes to the interface")
        case .localProgram: text("\(count) 个要在本机跑程序的连接", ja: "端末でプログラムを動かす接続 \(count) 件", en: count == 1 ? "1 connection that runs a program locally" : "\(count) connections that run programs locally")
        }
    }
    static var skillImportNote: String { text("技能照样先试跑。有新版本不会自动换，先给你看改了什么。", ja: "スキルはまず試します。新しいバージョンは自動では入れ替えず、変更点を先に見せます。", en: "Skills are tried first. New versions never replace these on their own; you see what changes first.") }
    static var skillImportNothingNew: String { text("都已经装着，没有要换的。", ja: "すべて導入済みで、変更はありません。", en: "Everything is already installed.") }
    static var skillImportInstall: String { text("装上", ja: "入れる", en: "Install") }
    static func skillImportReason(_ title: String) -> String { text("装上“\(title)”", ja: "「\(title)」を入れる", en: "Install “\(title)”") }
    static var skillImportRefused: String { text("这个文件装不了", ja: "このファイルは入れられません", en: "This File Can't Be Installed") }
    static var skillImportTooLarge: String { text("文件太大", ja: "ファイルが大きすぎます", en: "The file is too large") }
    static var skillImportFailed: String { text("读不到这个文件", ja: "ファイルを読めません", en: "Couldn't Read the File") }
    static var skillInstallFailed: String { text("没装上，再试一次", ja: "入れられませんでした。もう一度", en: "Couldn't Install. Try Again") }
    static var skillPackage: String { text("来自插件包", ja: "プラグイン", en: "From Plugin") }
    static func skillPackageReason(_ title: String, enabled: Bool) -> String {
        enabled
            ? text("启用插件包“\(title)”", ja: "プラグイン「\(title)」を使う", en: "Turn on the plugin “\(title)”")
            : text("停用插件包“\(title)”", ja: "プラグイン「\(title)」をオフにする", en: "Turn off the plugin “\(title)”")
    }
    static var skillPackageVersion: String { text("版本", ja: "バージョン", en: "Version") }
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
    static var skillTrial: String { text("试跑", ja: "試し", en: "Trial") }
    static func skillTrialSummary(_ trial: OwnerSkillTrial) -> String {
        switch trial.state {
        case .running: return text("正在试，结果出来写在这里", ja: "試しています。結果はここに出ます", en: "Trying it now. The result will show here")
        case .notNeeded: return text("不带它也都做到了", ja: "なくても全部できました", en: "Everything worked without it too")
        case .notRead: return text("该用的时候没有想起它", ja: "使うべきときに思い出しませんでした", en: "It wasn't picked up when it should have been")
        case .better, .notBetter, .undecided: break
        }
        guard let score = trial.score, let candidate = score.candidate else { return text("没试出结果", ja: "結果が出ませんでした", en: "The trial had no result") }
        return text(
            "\(score.total) 条里，带着它做到 \(candidate) 条，不带 \(score.baseline) 条",
            ja: "\(score.total) 件中、使うと \(candidate) 件、使わないと \(score.baseline) 件できました",
            en: "Of \(score.total) checks, \(candidate) met with it, \(score.baseline) without"
        )
    }
    static var skillTrialHeader: String { text("同样的事，带着它和不带各做一遍", ja: "同じことを、使った場合と使わない場合で試しました", en: "The Same Work, With and Without It") }
    static var skillTrialCheck: String { text("要做到的", ja: "できてほしいこと", en: "What It Should Do") }
    static var skillTrialWith: String { text("带着", ja: "あり", en: "With") }
    static var skillTrialWithout: String { text("不带", ja: "なし", en: "Without") }
    static func skillTrialCount(_ done: Int, of tasks: Int) -> String { "\(done)/\(tasks)" }
    static func skillTrialSpoken(_ check: OwnerSkillTrial.Check) -> String {
        let without = text("不带，\(check.tasks) 次做到 \(check.baseline) 次", ja: "なし、\(check.tasks) 回中 \(check.baseline) 回", en: "without it, \(check.baseline) of \(check.tasks)")
        guard let candidate = check.candidate else { return "\(check.text)\(listComma)\(without)" }
        let with = text("带着，\(check.tasks) 次做到 \(candidate) 次", ja: "あり、\(check.tasks) 回中 \(candidate) 回", en: "with it, \(candidate) of \(check.tasks)")
        return "\(check.text)\(listComma)\(with)\(listComma)\(without)"
    }
    private static var listComma: String { text("，", ja: "、", en: ", ") }
    static func skillTrialNote(tasks: Int) -> String {
        text(
            "\(tasks)/\(tasks) 是 \(tasks) 件事都做到。试跑不发出去、不动真文件。",
            ja: "\(tasks)/\(tasks) は \(tasks) 件すべてでできたという意味です。試しでは何も送らず、本物のファイルも変えません。",
            en: "\(tasks)/\(tasks) means it was met in all \(tasks) pieces of work. A trial sends nothing and never touches your real files."
        )
    }
    static var skillTrialSeeWork: String { text("看两边做出来的", ja: "両方の結果を見る", en: "See What Each Made") }
    static var skillTrialNoWork: String { text("还没有做出来的东西", ja: "まだ結果がありません", en: "Nothing Made Yet") }
    static var skillTrialSideMissing: String { text("这一边没有做", ja: "こちらは試していません", en: "This side wasn't run") }
    static var skillTrialFileHidden: String { text("太大或者不是文字，这里看不了", ja: "大きすぎるかテキストではないため表示できません", en: "Too large or not text, so it can't be shown here") }
    static func skillTrialOutcome(_ outcome: OwnerSkillTrialWork.Outcome) -> String {
        switch outcome {
        case .passed: text("做到了", ja: "できた", en: "Met")
        case .failed: text("没做到", ja: "できなかった", en: "Not met")
        case .unverified: text("看不出来", ja: "判断できない", en: "Couldn't tell")
        }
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
