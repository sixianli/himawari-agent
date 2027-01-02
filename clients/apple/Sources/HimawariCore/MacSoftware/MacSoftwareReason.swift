#if os(macOS) || os(Linux)
public enum MacSoftwareReason: Sendable, Equatable {
    case refused(MacStepDecision)
    case systemPermissionMissing(app: String)
    case ownerIsUsingTheApp
    case ownerKeepsTyping
    case noWindow
    case lookAgain
    case notWhatTheCardSays
    case busy(app: String)
    case jobEnded
    case appDidNotTakeIt
    case nothingKept
    case endedHalfway
    case changedSince
    case folderOnlyReads

    public var reason: DeviceActionReason { .said(line) }

    var line: LocalizedLine {
        switch self {
        case let .refused(decision): Self.line(for: decision)
        case let .systemPermissionMissing(app):
            Self.line("macOS 还没允许 Himawari 控制 \(app)。系统已经弹出请求，允许以后再试",
                      "macOS doesn't let Himawari control \(app) yet. A system prompt has been shown; try again once it's allowed",
                      "macOS がまだ Himawari に \(app) の操作を許可していません。表示された確認で許可してから、もう一度試してください")
        case .ownerIsUsingTheApp:
            Self.line("你正在用这个软件，Himawari 没有动。等你用完再试", "You're using this app, so Himawari didn't touch it. Try again when you're done", "使用中のため、何もしていません。使い終わってからもう一度試してください")
        case .ownerKeepsTyping:
            Self.line("你一直在打字，按快捷键会抢走你的字，所以没有按", "You kept typing, and pressing a shortcut would take your keystrokes, so it wasn't pressed", "入力が続いていたため、入力を妨げないようショートカットは押していません")
        case .noWindow:
            Self.line("找不到它的窗口，可能已经关了", "Its window can't be found; it may have been closed", "ウィンドウが見つかりません。閉じられた可能性があります")
        case .lookAgain:
            Self.line("窗口变了，找不到原来那一处，没有动。重新读一遍窗口再做", "The window changed and that spot is gone, so nothing was done. Read the window again first", "画面が変わって元の場所が見つからないため、何もしていません。もう一度読み取ってください")
        case .notWhatTheCardSays:
            Self.line("写的名字和 Mac 上真实的名字对不上，没有动", "The name given doesn't match the real one on this Mac, so nothing was done", "指定された名前がこの Mac の実際の名前と一致しないため、何もしていません")
        case let .busy(app):
            Self.line("另一件事正在用 \(app)，一次只能做一件。等那件用完再试", "\(app) is being used for something else, and only one thing runs at a time. Try again when that's finished", "\(app) で別の作業をしています。一度に一つしかできないため、終わってから試してください")
        case .jobEnded:
            Self.line("这件事已经结束，软件还给你了。要接着做就重新打开", "That work has ended and the app was handed back. Open it again to go on", "この作業は終了し、アプリはお返ししました。続けるにはもう一度開いてください")
        case .appDidNotTakeIt:
            Self.line("软件没有接受这一步。重新读一遍窗口，看现在是什么样", "The app didn't accept that step. Read the window again to see where things stand", "アプリがこの操作を受け付けませんでした。もう一度画面を読み取ってください")
        case .nothingKept:
            Self.line("没有留着这份文件改之前的样子，放不回去", "There's no copy of this file from before the change, so it can't be put back", "変更前のファイルが残っていないため、元に戻せません")
        case .endedHalfway:
            Self.line("当时没做完就断了，分不清后来你有没有改过，所以没有动", "It stopped halfway, so there's no telling whether you've edited it since. Nothing was changed", "途中で中断されたため、その後の変更を見分けられず、何もしていません")
        case .changedSince:
            Self.line("这份文件后来又改过，放回去会丢掉后来的内容，所以没有动", "This file has been edited since, and putting it back would lose that, so nothing was changed", "その後ファイルが編集されており、戻すと失われるため、何もしていません")
        case .folderOnlyReads:
            Self.line("这份文件所在的文件夹设成了“只能看”，在软件里打开就可能改到它，所以没有打开。要改的话，在 Himawari 的 Mac 设置里把这个文件夹改成“能看能改”", "This file's folder is set to view only, and opening it in an app could change it, so it wasn't opened. To allow changes, set the folder to view and change in Himawari's Mac settings", "このファイルのフォルダは閲覧のみです。アプリで開くと変更される可能性があるため、開いていません。変更するには Himawari の Mac の設定で編集可能にしてください")
        }
    }

    private static func line(for decision: MacStepDecision) -> LocalizedLine {
        switch decision {
        case .allowed: [:]
        case .askAboutTheApp:
            line("你还没同意 Himawari 用这个软件，要先问你", "You haven't agreed to let Himawari use this app yet, so it has to ask first", "このアプリの使用がまだ許可されていないため、先に確認が必要です")
        case .askAboutTheStep:
            line("这一步撤不回，要先问你", "This step can't be undone, so it has to ask first", "この操作は取り消せないため、先に確認が必要です")
        case .passwordApp:
            line("这是保管密码的软件，Himawari 不碰", "This app keeps passwords, so Himawari doesn't touch it", "パスワードを管理するアプリのため、Himawari は操作しません")
        case .terminalOnlyReads:
            line("终端只看不打字。要跑命令，用 Himawari 自己的电脑", "Terminals are read-only here. Commands run on Himawari's own computer", "ターミナルは閲覧のみです。コマンドは Himawari 専用のコンピュータで実行します")
        case .passwordField:
            line("这是密码框，Himawari 不看也不填，要你自己来", "This is a password field. Himawari neither reads nor fills it; that's for you", "パスワード欄のため、Himawari は読み取りも入力もしません。ご自身で入力してください")
        case .systemSettings:
            line("系统设置 Himawari 不改，要改的话告诉你在哪里改", "Himawari doesn't change system settings; it can tell you where to do it", "システム設定は変更しません。変更する場所をお伝えします")
        case .himawariItself:
            line("Himawari 不能操作它自己的 App，免得替你点同意", "Himawari can't operate its own app, so it can never say yes for you", "Himawari が代わりに許可してしまわないよう、自身のアプリは操作できません")
        case .notInstalled:
            line("这台 Mac 上没有这个软件", "This app isn't on this Mac", "この Mac にはこのアプリがありません")
        }
    }

    private static func line(_ chinese: String, _ english: String, _ japanese: String) -> LocalizedLine {
        ["zh-CN": chinese, "en": english, "ja": japanese]
    }
}
#endif
