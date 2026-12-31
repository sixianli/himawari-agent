import Foundation
import HimawariCore
import HimawariDesign

extension M {
    static var projectsTitle: String { text("项目", ja: "プロジェクト", en: "Projects") }
    static func projectSummary(_ project: ProjectSummary) -> String {
        "\(projectState(project.state)) · \(project.updatedAt.formatted(.relative(presentation: .named)))"
    }
    static var projectsEmpty: String { text("还没有项目", ja: "まだプロジェクトはありません", en: "No Projects Yet") }
    static var projectsLoadFailed: String { text("没读到项目，下拉再试一次", ja: "プロジェクトを読み込めませんでした。引っ張って再試行", en: "Couldn't load projects. Pull to try again") }
    static var projectLoadFailed: String { text("没读到，稍后再试", ja: "読み込めませんでした。あとでもう一度", en: "Couldn't load. Try again later") }
    static var projectOpen: String { text("打开", ja: "開く", en: "Open") }
    static var projectCode: String { text("代码", ja: "コード", en: "Code") }
    static var projectChanges: String { text("这一版的改动", ja: "この版の変更", en: "Changes in This Version") }
    static var projectChangesNow: String { text("还没存成一版的改动", ja: "まだ版になっていない変更", en: "Changes Not Yet in a Version") }
    static var projectChangesTitle: String { text("改动", ja: "変更", en: "Changes") }
    static var projectNoChanges: String { text("没有改动", ja: "変更はありません", en: "No Changes") }
    static var projectFiles: String { text("全部文件", ja: "すべてのファイル", en: "All Files") }
    static var projectSteps: String { text("过程", ja: "経過", en: "Steps") }
    static var projectOutput: String { text("输出", ja: "出力", en: "Output") }
    static var projectNoOutput: String { text("现在没有在跑命令", ja: "実行中のコマンドはありません", en: "No Commands Running") }
    static var projectCommandRunning: String { text("还在跑", ja: "実行中", en: "Still running") }
    static var projectCommandFailed: String { text("没跑成", ja: "失敗しました", en: "Failed") }
    static var projectVersions: String { text("以前的版本", ja: "以前の版", en: "Earlier Versions") }
    static var projectAbout: String { text("这个项目", ja: "このプロジェクト", en: "This Project") }
    static var projectAskInChat: String { text("要改什么，回聊天里说。", ja: "変えたいことは、チャットで伝えてください。", en: "To change something, say so in chat.") }
    static var projectVersionTitle: String { text("这一版", ja: "この版", en: "This Version") }
    static var projectGoBack: String { text("回到这一版", ja: "この版に戻す", en: "Go Back to This Version") }
    static var projectGoBackNote: String { text("现在这一版会留着，随时能再回来。", ja: "今の版は残ります。いつでも戻れます。", en: "The current version is kept. You can return to it anytime.") }
    static var projectProofTitle: String { text("怎么验的", ja: "確かめ方", en: "How It Was Checked") }
    static var projectProofNote: String { text("由没参与写代码的另一个 Himawari 验的。", ja: "コードを書いていない別の Himawari が確かめました。", en: "Checked by a separate Himawari that didn't write the code.") }
    static var projectNotCheckedYet: String { text("还没验", ja: "まだ確かめていません", en: "Not checked yet") }
    static var projectUnchecked: String { text("没验到", ja: "確かめられませんでした", en: "Couldn't be checked") }
    private static var pointing: String {
        #if os(macOS)
        "Click"
        #else
        "Tap"
        #endif
    }
    private static var pointingInJapanese: String {
        #if os(macOS)
        "行をクリックして"
        #else
        "行をタップして"
        #endif
    }
    static var projectTapALine: String { text("点某一行，说这里要改成什么样。", ja: "\(pointingInJapanese)、どう変えるかを伝えられます。", en: "\(pointing) a line to say how it should change.") }
    static var projectChangeHere: String { text("这里改成……", ja: "ここをこう変える…", en: "Change this to…") }
    static var projectSend: String { text("发给 Himawari", ja: "Himawari に送る", en: "Send to Himawari") }
    static var projectBinary: String { text("不是文字，没法逐行看", ja: "テキストではないため、行ごとに見られません", en: "Not text, so it can't be shown line by line") }
    static var projectFileTooLarge: String { text("太大了，这里看不了", ja: "大きすぎて表示できません", en: "Too large to show here") }
    static var projectFileMissing: String { text("这个文件已经不在了", ja: "このファイルはもうありません", en: "This file is no longer there") }
    static var projectFolderEmpty: String { text("这里还没有文件", ja: "まだファイルはありません", en: "No Files Yet") }
    static var projectStarting: String { text("正在把它跑起来", ja: "起動しています", en: "Starting It Up") }
    static var projectChecking: String { text("正在验收，验完就能打开", ja: "確認中です。終わると開けます", en: "Being checked. You can open it once that's done") }
    static var projectWaiting: String { text("它的电脑在排队，稍后再开", ja: "コンピュータが順番待ちです。あとで開いてください", en: "Its computer is waiting its turn. Try again shortly") }
    static var projectNothingToOpen: String { text("这个项目没有能打开的画面", ja: "このプロジェクトには開ける画面がありません", en: "This project has nothing to open") }
    static var projectUnreadable: String { text("启动说明写错了，回聊天里让 Himawari 改", ja: "起動の設定に誤りがあります。チャットで Himawari に直してもらってください", en: "Its start settings are wrong. Ask Himawari in chat to fix them") }
    static var projectDidNotStart: String { text("没跑起来", ja: "起動しませんでした", en: "It Didn't Start") }
    static var projectTryAgain: String { text("再试一次", ja: "もう一度", en: "Try Again") }
    static func projectPortTaken(_ port: Int) -> String {
        text("这台设备上别的程序占着它要用的端口 \(port)，关掉那个程序再打开", ja: "この端末の別のプログラムがポート \(port) を使っています。終了してからもう一度開いてください", en: "Another program on this device is using port \(port), which it needs. Quit that program, then open again")
    }
    static var projectOpenFailed: String { text("没连上，稍后再试", ja: "接続できませんでした。あとでもう一度", en: "Couldn't connect. Try again later") }

    static var projectRepositoryPrivate: String { text("私有仓库", ja: "非公開リポジトリ", en: "Private Repository") }
    static var projectOpensGithub: String { text("打开 GitHub", ja: "GitHub を開きます", en: "Opens GitHub") }
    static var projectOnGithub: String { text("在 GitHub 上看", ja: "GitHub で見る", en: "View on GitHub") }
    static func projectPullOnGithub(_ number: Int) -> String { text("在 GitHub 上看 PR \(number)", ja: "GitHub で PR \(number) を見る", en: "View PR \(number) on GitHub") }
    static var projectAutoMerge: String { text("检查和验收全过就自动合", ja: "チェックと確認がすべて通れば自動でマージ", en: "Merge Automatically When Everything Passes") }
    static var projectAutoMergeNote: String { text("改了检查配置的、合了会对外发布的，仍然先问你。", ja: "チェックの設定を変えるものと、マージで外に公開されるものは、必ず先に聞きます。", en: "Changes to the checks, and merges that would publish something, still ask you first.") }
    static var projectNotSaved: String { text("没改成，稍后再试", ja: "変更できませんでした。あとでもう一度", en: "Couldn't change it. Try again later") }
    static var projectMainChecks: String { text("主分支的检查", ja: "メインブランチのチェック", en: "Checks on the Main Branch") }
    static var projectLatelyMerged: String { text("最近合的", ja: "最近のマージ", en: "Recently Merged") }
    static var projectLineNow: String { text("现在", ja: "今", en: "Now") }
    static var projectLineRequirements: String { text("做到这几条才算做完", ja: "これがそろえば完成", en: "Done When") }
    static var projectLineChanges: String { text("这个 PR 的改动", ja: "この PR の変更", en: "Changes in This PR") }
    static var projectMerge: String { text("合并", ja: "マージ", en: "Merge") }
    static func projectMergeReason(_ number: Int) -> String { text("合并 PR \(number)", ja: "PR \(number) をマージする", en: "Merge PR \(number)") }
    static func projectAutoMergeReason(_ on: Bool) -> String { on ? text("打开自动合并", ja: "自動マージをオンにする", en: "Turn on automatic merging") : text("关掉自动合并", ja: "自動マージをオフにする", en: "Turn off automatic merging") }
    static var projectNotMerged: String { text("没有合并。可能刚有新的提交，看一眼现在的样子再合", ja: "マージしていません。新しいコミットが入ったかもしれません。今の状態を見てからもう一度", en: "Not merged. There may be a new commit. Check where it is now, then try again") }
    static var projectFixes: String { text("修过检查", ja: "チェックの修正", en: "Fixed Checks") }
    static var projectFixed: String { text("改好了", ja: "直しました", en: "Fixed") }
    static var projectFixing: String { text("正在改", ja: "直しています", en: "Being Fixed") }
    static var projectConflictSolved: String { text("冲突怎么合的", ja: "衝突のまとめ方", en: "How the Conflict Was Resolved") }
    static var projectConflictAsks: String { text("两边要的不一样，等你定", ja: "求めるものが食い違っています。決めてください", en: "The Two Sides Disagree. Your Call") }
    static var projectConflictTheirs: String { text("已经合进去的", ja: "すでにマージ済みの側", en: "Already Merged") }
    static var projectConflictOurs: String { text("这一件", ja: "こちらの側", en: "This One") }
    static var projectConflictTogether: String { text("合成了", ja: "まとめた結果", en: "Combined Into") }

    static func projectConflictAnswer(project: String, line: String, choice: String) -> String {
        text("项目“\(project)”的“\(line)”：\(choice)", ja: "プロジェクト「\(project)」の「\(line)」：\(choice)", en: "Project “\(project)”, “\(line)”: \(choice)")
    }

    static func projectBranch(_ name: String) -> String {
        text("分支 \(name)", ja: "ブランチ \(name)", en: "Branch \(name)")
    }

    static func projectMerged(_ merged: ProjectMainBranch.Merged) -> String {
        let at = merged.mergedAt.formatted(.dateTime.month().day().hour().minute())
        guard let version = merged.version else { return at }
        return "\(fileVersion(version)) · \(at)"
    }

    static func projectLineGroup(_ group: ProjectLineGroup) -> String {
        switch group {
        case .needsYou: text("等你", ja: "あなた待ち", en: "Needs You")
        case .working: text("在做", ja: "作業中", en: "In Progress")
        case .merging: text("在合并", ja: "マージ中", en: "Merging")
        case .merged: text("合好了", ja: "マージ済み", en: "Merged")
        }
    }

    static func projectLineState(_ state: ProjectState, after: String?) -> String {
        switch state {
        case .waiting:
            after.map { text("等“\($0)”做完再开始", ja: "「\($0)」が終わってから始めます", en: "Starts After “\($0)”") } ?? projectState(.waiting)
        case .done: text("合好了", ja: "マージ済み", en: "Merged")
        default: projectState(state)
        }
    }
    static var projectPullChecks: String { text("GitHub 上的检查", ja: "GitHub のチェック", en: "Checks on GitHub") }
    static var projectPullNoChecks: String { text("还没有检查", ja: "まだチェックはありません", en: "No checks yet") }

    static func projectPullLooked(_ date: Date) -> String {
        let at = date.formatted(.dateTime.month().day().hour().minute())
        return text("\(at) 看到的", ja: "\(at) 時点", en: "As of \(at)")
    }

    static func projectPullCheck(_ state: ProjectPullCheckState) -> String {
        switch state {
        case .running: text("在跑", ja: "実行中", en: "Running")
        case .passed: text("过了", ja: "合格", en: "Passed")
        case .failed: text("没过", ja: "不合格", en: "Failed")
        case .notStarted: text("GitHub 没跑起来", ja: "GitHub で未実行", en: "Not Run by GitHub")
        }
    }

    static func projectPull(_ pull: ProjectPull) -> String {
        switch pull.state {
        case .merged: text("合并了", ja: "マージ済み", en: "Merged")
        case .closed: text("关掉了，没有合并", ja: "マージせずに閉じました", en: "Closed Without Merging")
        case .open: "\(projectPullChecksSummary(pull)) · \(text("还没合并", ja: "未マージ", en: "Not Merged"))"
        }
    }

    private static func projectPullChecksSummary(_ pull: ProjectPull) -> String {
        let failed = pull.count(.failed)
        let running = pull.count(.running)
        if failed > 0 { return text("\(failed) 项检查没过", ja: "\(failed) 件のチェックが不合格", en: "\(failed) Checks Failed") }
        if running > 0 { return text("\(running) 项检查在跑", ja: "\(running) 件のチェックを実行中", en: "\(running) Checks Running") }
        let notStarted = pull.count(.notStarted)
        if notStarted > 0 { return text("\(notStarted) 项检查 GitHub 没跑起来", ja: "\(notStarted) 件のチェックは GitHub で未実行", en: "\(notStarted) Checks Not Run by GitHub") }
        if pull.items.isEmpty { return text("还没有检查", ja: "まだチェックなし", en: "No Checks Yet") }
        return text("检查全过", ja: "チェックはすべて合格", en: "All Checks Passed")
    }

    static func projectState(_ state: ProjectState) -> String {
        switch state {
        case .notStarted: text("还没开工", ja: "まだ始めていません", en: "Not Started")
        case .working: text("在做", ja: "作業中", en: "In Progress")
        case .checking: text("在验收", ja: "確認中", en: "Being Checked")
        case .overBudget: text("花到上限，停下了", ja: "上限に達して停止", en: "Stopped at the Limit")
        case .stuck: text("断了几次，停下了", ja: "何度か中断して停止", en: "Stopped After Several Failures")
        case .stopped: text("你叫停了", ja: "あなたが停止しました", en: "You Stopped It")
        case .unfinished: text("没全做到", ja: "一部できていません", en: "Not All Done")
        case .asking: text("两边要的不一样，等你定", ja: "食い違いがあり、あなたの判断待ち", en: "Waiting for Your Decision")
        case .waitingMerge: text("等你点合并", ja: "マージの確認待ち", en: "Waiting for You to Merge")
        case .merging: text("在排队合并", ja: "マージの順番待ち", en: "Waiting to Merge")
        case .waiting: text("等前一件做完", ja: "前の作業を待っています", en: "Waiting for Another")
        case .done: text("做好了", ja: "できました", en: "Done")
        }
    }

    static var projectPlan: String { text("计划", ja: "計画", en: "Plan") }
    static var projectOpenThisVersion: String { text("打开现在这一版", ja: "今の版を開く", en: "Open the Current Version") }
    static var projectStages: String { text("分段", ja: "段階", en: "Stages") }
    static var projectOtherLines: String { text("其他任务", ja: "そのほかの作業", en: "Other Tasks") }
    static var projectNotStartedLines: String { text("还没开始", ja: "まだ始めていないもの", en: "Not Started") }
    static var projectFinishedLines: String { text("做好了", ja: "できたもの", en: "Finished") }
    static var projectChecklist: String { text("总清单", ja: "全体のリスト", en: "Full Checklist") }
    static var projectSwapBack: String { text("换回原来说的", ja: "元に戻す", en: "Change It Back") }

    static func projectSwapBackWords(_ before: [String]) -> String {
        let words = before.map { "“\($0)”" }.joined(separator: "\n")
        return text("换回原来说的：\(words)", ja: "元に戻して：\(words)", en: "Change it back to: \(words)")
    }

    static var projectFilesGiven: String { text("你给的", ja: "あなたが渡したもの", en: "From You") }
    static var projectFilesMade: String { text("做出来的", ja: "できあがったもの", en: "Made for You") }
    static var projectPlanFiles: String { text("文件", ja: "ファイル", en: "Files") }
    static var projectCodeAndVersions: String { text("GitHub 和以前的版本", ja: "GitHub と以前の版", en: "GitHub and Earlier Versions") }
    static var projectCost: String { text("花费", ja: "費用", en: "Cost") }
    static var projectStopAll: String { text("全部停下", ja: "すべて止める", en: "Stop Everything") }
    static var projectStopAllWords: String { text("全部停下", ja: "全部止めて", en: "Stop everything") }
    static var projectStopAllNote: String { text("做好的留着，说“接着做”就从这里继续。", ja: "できたものは残ります。「続けて」と言えばここから再開します。", en: "Finished work is kept. Say “continue” to pick up from here.") }

    static var projectSayToCoordinator: String { text("和统筹说", ja: "まとめ役に話す", en: "Message the Coordinator") }
    static var projectSayToMaker: String { text("和做这件的说", ja: "この作業の担当に話す", en: "Message Whoever Is Doing This") }
    static var projectLineEmpty: String { text("要问要改，直接在这里说", ja: "質問や変更は、ここで直接どうぞ", en: "Ask or change anything about this here") }
    static var projectLineDetails: String { text("细节", ja: "詳細", en: "Details") }
    static var projectLineSteps: String { text("步骤", ja: "手順", en: "Steps") }
    static var projectChangedHands: String { text("停住过，换了一个接着做", ja: "途中で止まったため、別の担当が引き継ぎました", en: "Stalled, so Another One Took Over") }
    static var projectExchange: String { text("商量的原话", ja: "やりとりの原文", en: "What Was Said") }

    static func projectTalkedOver(with other: String, about: String) -> String {
        text("和“\(other)”商量：\(about)", ja: "「\(other)」と相談：\(about)", en: "With “\(other)”: \(about)")
    }

    static func projectLetterBy(_ who: String, _ at: Date) -> String {
        "\(who) · \(at.formatted(.dateTime.month().day().hour().minute()))"
    }

    static func projectLineProgress(_ state: ProjectState, step: String?, after: String?) -> String {
        switch state {
        case .merging: text("写好了，正在合进去", ja: "できあがり、マージ中", en: "Finished, Merging Now")
        case .done: text("做好了", ja: "できました", en: "Done")
        case .working: step.map { text("在做：\($0)", ja: "作業中：\($0)", en: "Now: \($0)") } ?? projectLineState(state, after: after)
        default: projectLineState(state, after: after)
        }
    }

    static func projectStage(_ state: ProjectPlan.Stage.State) -> String {
        switch state {
        case .passed: text("做好了", ja: "できました", en: "Done")
        case .now: text("正在做", ja: "作業中", en: "In Progress")
        case .later: text("还没开始", ja: "まだ始めていません", en: "Not Started")
        }
    }

    static func projectProgress(_ page: ProjectPage) -> String {
        guard let plan = page.plan, !plan.checklist.isEmpty else {
            return page.lines.isEmpty ? text("正在定计划", ja: "計画を立てています", en: "Making a Plan") : projectPlan
        }
        let count = "\(plan.met)/\(plan.checklist.count)"
        let progress = if let until = plan.waitsUntil {
            text("\(clock(until)) 接着做", ja: "\(clock(until)) に再開", en: "Continues at \(clock(until))")
        } else if plan.finalCheck {
            text("总验过了 \(count) 条", ja: "最終確認 \(count) 件", en: "Final Check \(count)")
        } else {
            text("过了 \(count) 条", ja: "\(count) 件クリア", en: "\(count) Passed")
        }
        let waiting = page.waitingForYou.count
        guard waiting > 0 else { return progress }
        return "\(text("\(waiting) 件等你", ja: "\(waiting) 件があなた待ち", en: "\(waiting) Waiting for You")) · \(progress)"
    }

    static func projectCostLine(_ page: ProjectPage) -> String {
        let spent = dollars(page.spentMicros)
        guard let budget = page.budgetMicros else { return text("\(spent) 美元", ja: "\(spent) ドル", en: "$\(spent)") }
        return text("\(spent)/\(dollars(budget)) 美元", ja: "\(spent)/\(dollars(budget)) ドル", en: "$\(spent) of $\(dollars(budget))")
    }

    private static func clock(_ date: Date) -> String {
        Calendar.current.isDateInToday(date) ? date.formatted(date: .omitted, time: .shortened) : date.formatted(.dateTime.month().day().hour().minute())
    }

    static var projectSee: String { text("看项目", ja: "プロジェクトを見る", en: "View Project") }
    static var projectSeeProgress: String { text("看做到哪了", ja: "進み具合を見る", en: "See Progress") }
    static var projectPeek: String { text("先看看样子", ja: "今の姿を見る", en: "Peek at It Now") }

    static func projectOutcome(_ outcome: ProjectOutcome?) -> String {
        switch outcome {
        case .met: text("过了", ja: "確認済み", en: "Met")
        case .unmet: text("没过", ja: "できていません", en: "Not met")
        case .unchecked: projectUnchecked
        case nil: projectNotCheckedYet
        }
    }

    static func projectCardTitle(_ page: ProjectPage) -> String {
        switch page.state {
        case .done: text("\(page.name)做好了", ja: "\(page.name)ができました", en: "\(page.name) Is Done")
        case .unfinished where page.lacking > 0: text("\(page.name)还差 \(page.lacking) 条", ja: "\(page.name)はあと \(page.lacking) 件", en: "\(page.name): \(page.lacking) Still to Go")
        case .overBudget, .stuck, .stopped: text("\(page.name)停在这里", ja: "\(page.name)はここで停止中", en: "\(page.name) Is Paused")
        case .notStarted, .working, .checking, .unfinished, .asking, .waitingMerge, .merging, .waiting: page.name
        }
    }

    static func projectCardDetail(_ page: ProjectPage, doing: String?) -> String {
        switch page.state {
        case .done where page.allMet: "\(projectRequirements(page)) · \(projectSpent(page))"
        case .done, .unfinished: projectSpent(page)
        case .working: doing ?? projectState(.working)
        case .overBudget:
            page.budgetMicros.map { text("花到你定的 \(dollars($0)) 美元了", ja: "決めた上限 \(dollars($0)) ドルに達しました", en: "Reached your limit of $\(dollars($0))") } ?? projectState(.overBudget)
        case .notStarted, .checking, .stuck, .stopped, .asking, .waitingMerge, .merging, .waiting: projectState(page.state)
        }
    }

    static func projectRequirements(_ page: ProjectPage) -> String {
        if page.allMet {
            return text("\(page.requirements.count) 条都验过了", ja: "\(page.requirements.count) 件すべて確認済み", en: "All \(page.requirements.count) Checked")
        }
        if page.state == .unfinished {
            return text("还差 \(page.lacking) 条", ja: "あと \(page.lacking) 件", en: "\(page.lacking) Still to Go")
        }
        return text("做到这几条才算做完", ja: "これがそろえば完成", en: "Done When")
    }

    static func projectSpent(_ page: ProjectPage) -> String {
        let spent = dollars(page.orderSpentMicros)
        guard let budget = page.budgetMicros else { return text("花了 \(spent) 美元", ja: "\(spent) ドル使用", en: "Spent $\(spent)") }
        return text("花了 \(spent) 美元，最多 \(dollars(budget)) 美元", ja: "\(spent) ドル使用、上限 \(dollars(budget)) ドル", en: "Spent $\(spent) of $\(dollars(budget))")
    }

    private static func dollars(_ micros: Int) -> String {
        (Double(micros) / 1_000_000).formatted(.number.precision(.fractionLength(2)))
    }

    static func projectLine(_ number: Int) -> String {
        text("第 \(number) 行", ja: "\(number) 行目", en: "Line \(number)")
    }

    static func projectSuggestion(project: String, path: String, line: Int, source: ProjectChangesPage.Source, words: String) -> String {
        let place = switch source {
        case let .version(version?): text("第 \(version) 版的 \(path) 第 \(line) 行", ja: "第 \(version) 版の \(path) \(line) 行目", en: "version \(version), \(path), line \(line)")
        case .version(nil): text("\(path) 第 \(line) 行", ja: "\(path) \(line) 行目", en: "\(path), line \(line)")
        case let .line(_, title): text("“\(title)”这件事的 \(path) 第 \(line) 行", ja: "「\(title)」の \(path) \(line) 行目", en: "“\(title)”, \(path), line \(line)")
        }
        return text("项目“\(project)”，\(place)：\(words)", ja: "プロジェクト「\(project)」、\(place)：\(words)", en: "Project “\(project)”, \(place): \(words)")
    }

    static func projectGoBackWords(project: String, version: Int) -> String {
        text("项目“\(project)”回到第 \(version) 版", ja: "プロジェクト「\(project)」を第 \(version) 版に戻して", en: "Take project “\(project)” back to version \(version)")
    }

    static func projectRenamed(_ path: String) -> String {
        text("原来叫 \(path)", ja: "元の名前：\(path)", en: "Was \(path)")
    }
}
