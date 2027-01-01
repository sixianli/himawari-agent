import Foundation

extension M {
    static var exportAction: String { text("导出我的数据", ja: "自分のデータをエクスポート", en: "Export My Data") }
    static var exportLead: String {
        text(
            "聊天、照片和文件、做过的事、记忆和规则，放进一个压缩包。换台电脑双击就能看和搜。",
            ja: "チャット、写真とファイル、やったこと、記憶とルールを 1 つの ZIP にまとめます。別のコンピューターでもダブルクリックで見たり検索したりできます。",
            en: "Chats, photos and files, things done, memories and rules, all in one ZIP. Double-click it on any computer to read and search."
        )
    }
    static var exportStart: String { text("导出", ja: "エクスポート", en: "Export") }
    static var exportNote: String {
        text(
            "不含密码和密钥。照片、扫描件里拍到的查不出来，发给别人前请自己看一眼。",
            ja: "パスワードやキーは含まれません。写真やスキャンに写り込んだものは確認できないので、人に渡す前に自分で見てください。",
            en: "Passwords and keys are left out. Anything captured in photos or scans can't be checked, so take a look before sharing it."
        )
    }
    static var exportWorking: String { text("正在打包", ja: "まとめています", en: "Packing") }
    static func exportStage(_ stage: String, done: Int, total: Int) -> String? {
        let name: String
        switch stage {
        case "files": name = text("照片和文件", ja: "写真とファイル", en: "Photos and files")
        case "chats": name = text("聊天", ja: "チャット", en: "Chats")
        case "actions": name = text("做过的事", ja: "やったこと", en: "Things done")
        case "memory": name = text("记忆和规则", ja: "記憶とルール", en: "Memories and rules")
        case "finishing": return text("最后收尾", ja: "仕上げ中", en: "Finishing up")
        default: return nil
        }
        return total > 0 ? "\(name) \(done) / \(total)" : name
    }
    static var exportLeave: String { text("可以离开这页，好了会通知你。", ja: "このページを離れても大丈夫です。できたらお知らせします。", en: "You can leave this page. You'll be notified when it's ready.") }
    static var exportContents: String { text("包里有", ja: "中身", en: "What's inside") }
    static var exportContentRows: [String] {
        [
            text("打开看.html", ja: "打开看.html（これを開く）", en: "打开看.html (open this)"),
            text("聊天", ja: "聊天（チャット）", en: "聊天 (chats)"),
            text("照片和文件", ja: "照片和文件（写真とファイル）", en: "照片和文件 (photos and files)"),
            text("做过的事", ja: "做过的事（やったこと）", en: "做过的事 (things done)"),
            text("技能", ja: "技能（スキル）", en: "技能 (skills)"),
            text("Himawari 的邮箱", ja: "Himawari 的邮箱（Himawari のメール）", en: "Himawari 的邮箱 (Himawari's mail)"),
            text("记忆和规则", ja: "记忆和规则（記憶とルール）", en: "记忆和规则 (memories and rules)"),
            text("没放进去的", ja: "没放进去的（入れなかったもの）", en: "没放进去的 (left out)"),
        ]
    }
    static func exportKeptUntil(_ date: Date, now: Date) -> String {
        let moment = statusMoment(date, now: now)
        return text("服务器上的这份 \(moment) 删掉。", ja: "サーバー上のコピーは \(moment) に削除されます。", en: "The copy on the server is deleted at \(moment).")
    }
    static var exportSave: String { text("存到文件", ja: "“ファイル”に保存", en: "Save to Files") }
    static func exportDownloading(received: Int, total: Int) -> String {
        let style = ByteCountFormatter.CountStyle.file
        let done = ByteCountFormatter.string(fromByteCount: Int64(received), countStyle: style)
        let all = ByteCountFormatter.string(fromByteCount: Int64(total), countStyle: style)
        return text("正在下载 \(done) / \(all)", ja: "ダウンロード中 \(done) / \(all)", en: "Downloading \(done) of \(all)")
    }
    static var exportSaved: String { text("已存到文件", ja: "保存しました", en: "Saved") }
    static var exportInterrupted: String { text("下载断了。再点一次，从断的地方接着下。", ja: "ダウンロードが途切れました。もう一度タップすると続きから再開します。", en: "The download was interrupted. Tap again to pick up where it stopped.") }
    static var exportDamaged: String { text("下载到的文件不完整，已经丢掉。再点一次重新下载。", ja: "ダウンロードしたファイルが壊れていたため破棄しました。もう一度タップしてやり直してください。", en: "The downloaded file was damaged and has been discarded. Tap again to download it anew.") }
    static var exportRemove: String { text("现在就从服务器删掉", ja: "今すぐサーバーから削除", en: "Delete from the Server Now") }
    static var exportRemoveFailed: String { text("没删成，请再试一次。", ja: "削除できませんでした。もう一度お試しください。", en: "It wasn't deleted. Try again.") }
    static var exportStartFailed: String { text("没能开始，请再试一次。", ja: "開始できませんでした。もう一度お試しください。", en: "It couldn't start. Try again.") }
    static func exportFailed(_ code: String?) -> String {
        switch code {
        case "DATA_EXPORT_DISK_FULL": text("服务器上的空间不够，打不下这个包。", ja: "サーバーの空き容量が足りず、まとめられませんでした。", en: "The server doesn't have enough space for this ZIP.")
        case "DATA_EXPORT_INTERRUPTED": text("打包时服务器几次重启，没有打完。请再试一次。", ja: "途中でサーバーが何度か再起動し、まとめきれませんでした。もう一度お試しください。", en: "The server restarted several times and packing didn't finish. Try again.")
        default: text("上次没有打包成功，请再试一次。", ja: "前回はまとめられませんでした。もう一度お試しください。", en: "Last time it couldn't be packed. Try again.")
        }
    }
    static var exportUnreachable: String { text("读不到导出的情况", ja: "エクスポートの状況を読み込めません", en: "Can't load your export") }

    static var importGroup: String { text("导入记忆", ja: "記憶をインポート", en: "Import memories") }
    static var importFrom: String { text("从哪来", ja: "どこから", en: "From") }
    static func importSource(_ source: MemoryImportSource) -> String {
        switch source {
        case .codex: text("Codex 的记忆文件", ja: "Codex の記憶ファイル", en: "Codex memory files")
        case .assistant: text("ChatGPT、Claude 等其他 AI", ja: "ChatGPT、Claude など他の AI", en: "ChatGPT, Claude and other AIs")
        case .himawari: text("以前导出的 JSON 文件", ja: "以前エクスポートした JSON ファイル", en: "An earlier JSON export")
        }
    }
    static func importSourceHelp(_ source: MemoryImportSource) -> String {
        switch source {
        case .codex:
            text(
                "选 memory_summary.md、MEMORY.md，也可以加上 AGENTS.md，可以多选",
                ja: "memory_summary.md、MEMORY.md を選びます。AGENTS.md も追加でき、複数選択できます",
                en: "Pick memory_summary.md and MEMORY.md, and AGENTS.md if you like. You can pick several"
            )
        case .assistant:
            text("让它把关于你的记忆列出来，再贴到这里", ja: "あなたについての記憶を書き出してもらい、ここに貼り付けます", en: "Ask it to list what it remembers about you, then paste it here")
        case .himawari:
            text(
                "只认以前下载的 himawari-memories.json；现在导出的压缩包不能在这里导入",
                ja: "以前ダウンロードした himawari-memories.json だけです。今のエクスポートの ZIP はここではインポートできません",
                en: "Only the himawari-memories.json downloaded earlier. Today's ZIP export can't be imported here"
            )
        }
    }
    static var aiStep1: String { text("第 1 步：复制下面这段话，发给你在用的 AI。", ja: "ステップ 1：下の文をコピーして、使っている AI に送ります。", en: "Step 1: Copy the text below and send it to the AI you use.") }
    static var aiPrompt: String {
        text(
            "请把你记住的关于我的所有信息逐条列出来，包括我的身份、偏好、习惯、正在做的事、身边的人，以及我对你提过的做事要求。每条一行，以“- ”开头，尽量用我当时的原话。不要列出密码、证件号、银行卡号这类信息。只列信息，不要加解释。",
            ja: "あなたが覚えている私についての情報を、1 行に 1 つずつすべて書き出してください。私の身元、好み、習慣、取り組んでいること、身近な人、あなたへの頼み方も含めます。各行は「- 」で始め、できるだけ私の言葉どおりに書いてください。パスワード、身分証番号、カード番号のような情報は書かないでください。説明は付けず、情報だけを書いてください。",
            en: "List everything you remember about me, one item per line: who I am, my preferences, habits, what I'm working on, the people around me, and how I've asked you to do things. Start each line with \"- \" and use my own words where you can. Leave out passwords, ID numbers and card numbers. Only list the facts, no explanations."
        )
    }
    static var copyPrompt: String { text("复制这段话", ja: "この文をコピー", en: "Copy this text") }
    static var copied: String { text("已复制", ja: "コピーしました", en: "Copied") }
    static var aiStep2: String { text("第 2 步：把它的回答整段贴到这里。", ja: "ステップ 2：その回答をまるごとここに貼り付けます。", en: "Step 2: Paste its whole answer here.") }
    static var importPasted: String { text("导入", ja: "インポート", en: "Import") }
    static var confirmImportPasted: String { text("从别的 AI 导入记忆", ja: "ほかの AI から記憶をインポート", en: "Import memories from another AI") }
    static var importReading: String { text("正在拆分、分类、核对是否已经记着……", ja: "分けて、分類して、もう覚えているか確かめています……", en: "Splitting, sorting and checking what's already remembered…") }
    static func importSummary(found: Int, shown: Int, on: Int) -> String {
        if found > shown {
            return text(
                "找到 \(found) 条，这次列出前 \(shown) 条，已勾 \(on) 条",
                ja: "\(found) 件見つかり、最初の \(shown) 件を表示、\(on) 件にチェック",
                en: "Found \(found), showing the first \(shown), \(on) ticked"
            )
        }
        return text("找到 \(found) 条，已勾 \(on) 条", ja: "\(found) 件見つかり、\(on) 件にチェック", en: "Found \(found), \(on) ticked")
    }
    static func importFlag(_ flag: String) -> String? {
        switch flag {
        case "duplicate": return text("已经记着，跳过", ja: "もう覚えているので飛ばします", en: "Already remembered, skipped")
        case "secret": return text("像是密码或证件号，默认不导入", ja: "パスワードや身分証番号のようなので、既定ではインポートしません", en: "Looks like a password or ID number, off by default")
        case "unclassified": return text("没能分类，默认不导入", ja: "分類できなかったので、既定ではインポートしません", en: "Couldn't be sorted, off by default")
        case "similar": return text("可能已经记着，默认不导入", ja: "もう覚えているかもしれないので、既定ではインポートしません", en: "May already be remembered, off by default")
        case "unchecked": return text("没能核对是否重复，默认不导入", ja: "重複を確かめられなかったので、既定ではインポートしません", en: "Couldn't check for duplicates, off by default")
        case "coding": return text("写代码的经验，默认不导入", ja: "コーディングの知見なので、既定ではインポートしません", en: "A coding tip, off by default")
        default: return nil
        }
    }
    static func importCommit(_ count: Int) -> String { text("导入勾选的 \(count) 条", ja: "チェックした \(count) 件をインポート", en: "Import \(count) ticked") }
    static func confirmImport(_ count: Int) -> String { text("导入 \(count) 条记忆", ja: "記憶 \(count) 件をインポート", en: "Import \(count) memories") }
    static func importDone(_ count: Int) -> String { text("已导入 \(count) 条", ja: "\(count) 件をインポートしました", en: "Imported \(count)") }
    static var importEmpty: String {
        text("没有找到可以导入的内容。确认选对了文件，或贴的是那个 AI 的回答。", ja: "インポートできる内容が見つかりません。ファイルが正しいか、AI の回答を貼り付けたか確かめてください。", en: "Nothing to import. Check you picked the right file or pasted the AI's answer.")
    }
    static var importUnreadable: String { text("文件读不出来，或者格式不对。", ja: "ファイルを読めないか、形式が違います。", en: "The file can't be read or isn't in the right format.") }
    static func importTooMany(_ maximum: Int) -> String { text("一次最多选 \(maximum) 个文件。", ja: "一度に選べるのは \(maximum) ファイルまでです。", en: "Pick at most \(maximum) files at a time.") }
    static func importTooLong(_ name: String, _ maximum: Int) -> String {
        text("“\(name)”超过 \(maximum) 个字，请拆开分几次导入。", ja: "「\(name)」が \(maximum) 文字を超えています。分けてインポートしてください。", en: "“\(name)” is over \(maximum) characters. Split it and import in parts.")
    }

    static var serverStatusTitle: String { text("服务器状态", ja: "サーバーの状態", en: "Server status") }
    static func statusOverallValue(_ status: String) -> String {
        switch status {
        case "healthy": text("正常", ja: "正常", en: "Normal")
        case "degraded": text("有部件不正常", ja: "一部に問題あり", en: "Partly down")
        case "not_ready": text("还没准备好", ja: "準備中", en: "Not ready")
        default: text("没在运行", ja: "停止中", en: "Not running")
        }
    }
    static var statusAllNormal: String { text("一切正常", ja: "すべて正常", en: "Everything is normal") }
    static func statusPartsDown(_ names: [String]) -> String {
        let joined = names.joined(separator: text("、", ja: "、", en: ", "))
        return text("\(joined)不正常", ja: "\(joined)に問題があります", en: "\(joined) not working")
    }
    static var statusPartsDownDetail: String {
        text("其他部件都正常，下面标了是哪一项", ja: "ほかの部品は正常です。下に該当の項目を示しています", en: "Everything else is normal; the affected part is marked below")
    }
    static func statusHardwareTight(_ part: String) -> String {
        text("\(part)快不够用了", ja: "\(part)の余裕が少なくなっています", en: "\(part) is running low")
    }
    static var statusServicesHeader: String { text("服务", ja: "サービス", en: "Services") }
    static var statusHardwareHeader: String { text("硬件", ja: "ハードウェア", en: "Hardware") }
    static var statusHardwareFooter: String {
        text("处理器用量 ≥ 90% 或内存、磁盘剩不到 10% 变黄，剩不到 5% 变红。", ja: "使用率 90% 以上か、メモリ・ディスクの残りが 10% 未満で黄、5% 未満で赤。", en: "Yellow at 90% processor use or under 10% memory or disk left; red under 5%.")
    }
    static var statusDeploymentHeader: String { text("版本", ja: "バージョン", en: "Version") }
    static func statusPartName(_ name: String) -> String {
        switch name {
        case "service": text("主程序", ja: "メインプログラム", en: "Main program")
        case "model-provider": text("模型连接", ja: "モデルへの接続", en: "Model connection")
        case "judgment": text("自动判断", ja: "自動判断", en: "Automatic checks")
        case "memory-embedding": text("记忆检索", ja: "記憶の検索", en: "Memory search")
        case "memory-persistence": text("记忆存储", ja: "記憶の保存", en: "Memory storage")
        case "memory-background": memoryBackgroundName
        case "sqlite": text("数据库", ja: "データベース", en: "Database")
        case "schema": text("数据库结构", ja: "データベースの構造", en: "Database structure")
        case "payload-keyring": text("加密钥匙", ja: "暗号鍵", en: "Encryption keys")
        case "identity-trust": text("登录验证", ja: "サインインの確認", en: "Sign-in check")
        case "isolated-failures": text("单个任务", ja: "個別の作業", en: "Individual jobs")
        case "run-dispatch": text("任务派发", ja: "作業の割り当て", en: "Starting jobs")
        case "memory-consumer": text("记忆写入", ja: "記憶の書き込み", en: "Writing memories")
        case "recovery": text("中断恢复", ja: "中断からの復旧", en: "Recovery")
        case "authority": text("运行权", ja: "実行権", en: "Run lock")
        default: name
        }
    }
    static func judgmentName(_ kind: String) -> String? {
        switch kind {
        case "ownerIntent": text("认出你要什么", ja: "頼みごとの見分け", en: "Reading what you asked for")
        case "outsideEffect": text("看会不会动到外面", ja: "外への影響の確認", en: "Checking for outside effects")
        case "browserSubmission": text("网页提交前的检查", ja: "ウェブ送信前の確認", en: "Checks before web forms are sent")
        case "outboundContent": text("外发内容的检查", ja: "送信内容の確認", en: "Checks on what goes out")
        case "taskBrief": text("派任务前的检查", ja: "作業を任せる前の確認", en: "Checks before handing off a task")
        case "webRequest": text("上网请求的检查", ja: "ウェブへのリクエストの確認", en: "Checks on web requests")
        case "importDuplicate": text("导入记忆查重", ja: "取り込む記憶の重複確認", en: "Finding duplicate imported memories")
        case "standingRequest": text("核对你立的规矩", ja: "決まりごとの確認", en: "Confirming your standing rules")
        case "purchase": text("付款前的检查", ja: "支払い前の確認", en: "Checks before paying")
        case "runEnding": text("看事情办完没有", ja: "用件が終わったかの確認", en: "Checking whether a job is done")
        case "viewWatch": text("盯着画面看有没有做错", ja: "映像で間違いがないかの確認", en: "Watching the camera for mistakes")
        case "runProof": text("看成品检查过没有", ja: "できあがりを確かめたかの確認", en: "Checking whether results were tested")
        case "phoneAgreement": text("打电话时答应的事", ja: "電話での約束の確認", en: "Checking what's agreed to on calls")
        case "phoneFacts": text("打电话时说的信息", ja: "電話で伝える情報の確認", en: "Checking what's said on calls")
        case "phoneConfirmation": text("电话里订好没有", ja: "電話での予約成立の確認", en: "Checking that a booking is confirmed")
        case "memoryEvidence": text("核对记忆的出处", ja: "記憶の根拠の確認", en: "Checking where memories come from")
        case "saidWhileWorking": text("认出干活时的插话", ja: "作業中の一言の見分け", en: "Reading what you say mid-job")
        case "sentAway": text("认出叫它离开的话", ja: "通話を終える一言の見分け", en: "Reading when you send it away")
        case "lookAllowed": text("看照片能不能画", ja: "写真を絵にしてよいかの確認", en: "Checking whether a photo can be drawn")
        case "recallPick": text("挑旧对话", ja: "過去の会話選び", en: "Picking past chats")
        case "recallUse": text("看旧对话用上没有", ja: "過去の会話が役立ったかの確認", en: "Checking whether past chats helped")
        case "messageEffort": text("认出难的那句", ja: "難しい質問の見分け", en: "Spotting hard questions")
        case "ownRecord": text("认出自己记事的文件", ja: "自分用の記録の見分け", en: "Spotting its own notes")
        case "appTool": text("看应用的工具会做什么", ja: "アプリの操作が何をするかの確認", en: "Checking what an app's tools do")
        case "openingWords": text("看开头那句过没过时", ja: "前置きが古くなったかの確認", en: "Checking whether the opening line is outdated")
        default: nil
        }
    }
    static func statusLevelValue(_ level: ServerStatusLevel) -> String {
        switch level {
        case .good: text("正常", ja: "正常", en: "Normal")
        case .warning, .bad: text("不正常", ja: "問題あり", en: "Down")
        case .unchecked: text("还没检查", ja: "未確認", en: "Not checked")
        }
    }
    static func statusReason(_ code: String?) -> String? {
        guard let code else { return nil }
        switch code {
        case "MODEL_ROUTE_UNREACHABLE": return text("连不上模型路由", ja: "モデルのルーターにつながりません", en: "Can't reach the model router")
        case "MODEL_ROUTE_TIMEOUT": return text("模型路由 3 秒内没回应", ja: "モデルのルーターが 3 秒以内に応答しません", en: "The model router didn't answer within 3 seconds")
        case "MODEL_ROUTE_KEY_NOT_CONFIGURED", "MODEL_ROUTE_KEY_EMPTY": return text("没配模型路由的密钥", ja: "モデルのルーターの鍵が設定されていません", en: "No key set for the model router")
        case "MODEL_ROUTE_NOT_CONFIGURED": return text("没配模型路由", ja: "モデルのルーターが設定されていません", en: "No model router set up")
        case "JUDGMENT_TIMED_OUT": return text("连着三次没按时答完", ja: "3 回続けて時間内に答えが返りませんでした", en: "No answer in time, three times in a row")
        case "JUDGMENT_MODEL_MISSING": return text("模型列表里找不到用来判断的模型", ja: "判断に使うモデルがモデル一覧にありません", en: "The model used for these checks isn't in the model list")
        case "JUDGMENT_NOT_SENT": return text("内容含密钥，没有发出去", ja: "内容に鍵が含まれるため送信しませんでした", en: "Not sent because the content contains a key")
        case "JUDGMENT_ANSWER_INVALID": return text("连着三次没给出能用的答案", ja: "3 回続けて使える答えが返りませんでした", en: "No usable answer, three times in a row")
        case "MODEL_SERVICE_QUOTA_EXCEEDED": return text("模型供应商说额度用完了，要去它那里充值或调高花费上限", ja: "モデルの提供元が枠を使い切ったと言っています。チャージするか利用上限を上げてください", en: "The model provider says the quota is used up. Add credit or raise the spend limit there")
        case "RECENT_ISOLATED_FAILURES": return text("最近有任务出错停下，没影响别的", ja: "最近エラーで止まった作業がありますが、ほかには影響していません", en: "A recent job failed and stopped; nothing else was affected")
        case "MODEL_SERVICE_REFUSED": return text("模型服务拒绝了请求", ja: "モデルサービスがリクエストを拒否しました", en: "The model service refused the request")
        default:
            if code.hasPrefix("MODEL_SERVICE_REFUSED_"), let status = Int(code.dropFirst("MODEL_SERVICE_REFUSED_".count)) {
                return statusModelRefused(status)
            }
            if code.hasPrefix("MODEL_ROUTE_HTTP_") {
                let status = code.dropFirst("MODEL_ROUTE_HTTP_".count)
                return text("模型路由回了错误 \(status)", ja: "モデルのルーターがエラー \(status) を返しました", en: "The model router returned error \(status)")
            }
            return code
        }
    }
    static func statusModelRefused(_ status: Int) -> String {
        switch status {
        case 401, 402, 403:
            text("模型服务拒绝了请求（HTTP \(status)），多半是密钥失效或套餐到期", ja: "モデルサービスがリクエストを拒否しました（HTTP \(status)）。キーの失効かプランの期限切れの可能性が高いです", en: "The model service refused the request (HTTP \(status)), most likely an invalid key or an ended plan")
        case 429:
            text("模型服务在限流（HTTP 429）", ja: "モデルサービスがレート制限中です（HTTP 429）", en: "The model service is rate limiting (HTTP 429)")
        case 500...599:
            text("模型服务出错（HTTP \(status)）", ja: "モデルサービスでエラーが起きています（HTTP \(status)）", en: "The model service is failing (HTTP \(status))")
        default:
            text("模型服务拒绝了请求（HTTP \(status)）", ja: "モデルサービスがリクエストを拒否しました（HTTP \(status)）", en: "The model service refused the request (HTTP \(status))")
        }
    }
    static func statusReasonSince(_ reason: String, since: String, alerted: Bool) -> String {
        alerted
            ? text("\(reason) · 从 \(since) 起，已推送提醒", ja: "\(reason) · \(since) から。通知済み", en: "\(reason) · since \(since), alert sent")
            : text("\(reason) · 从 \(since) 起", ja: "\(reason) · \(since) から", en: "\(reason) · since \(since)")
    }
    static func statusReasonFor(_ names: [String], _ reason: String) -> String {
        let joined = names.joined(separator: text("、", ja: "、", en: ", "))
        return text("\(joined)：\(reason)", ja: "\(joined)：\(reason)", en: "\(joined): \(reason)")
    }
    static var statusRecallPickEffect: String {
        text("聊天照常。旧对话没自动带上，Himawari 仍能自己去搜。", ja: "会話は普段どおりです。過去の会話は自動で添えられませんが、Himawari が自分で探せます。", en: "Chats work as usual. Past chats aren't added on their own, but Himawari can still search them.")
    }
    static var statusProcessorBusy: String { text("处理器正忙，不影响使用。", ja: "プロセッサが混み合っていますが、利用に影響はありません。", en: "The processor is busy. This doesn't affect use.") }
    static var statusChatsFailUntilBack: String {
        text("对话和记忆整理会失败，恢复后自动继续", ja: "会話と記憶の整理は失敗します。復旧すると自動で再開します", en: "Chats and memory upkeep will fail until it's back, then pick up on their own")
    }
    static func statusRunningFor(_ seconds: TimeInterval) -> String {
        let duration = statusDuration(seconds)
        return text("已运行 \(duration)", ja: "\(duration) 稼働中", en: "Up \(duration)")
    }
    static func statusDuration(_ seconds: TimeInterval) -> String {
        let formatter = DateComponentsFormatter()
        formatter.allowedUnits = seconds >= 86_400 ? [.day, .hour] : [.hour, .minute]
        formatter.unitsStyle = .short
        formatter.maximumUnitCount = 2
        return formatter.string(from: max(60, seconds)) ?? ""
    }
    static var statusProcessor: String { text("处理器", ja: "プロセッサ", en: "Processor") }
    static func statusProcessorDetail(cores: Int, load: Double) -> String {
        let average = load.formatted(.number.precision(.fractionLength(2)))
        return text("\(cores) 核，近 1 分钟平均负载 \(average)", ja: "\(cores) コア、直近 1 分の平均負荷 \(average)", en: "\(cores) cores, 1-minute load average \(average)")
    }
    static func statusPercent(_ value: Double) -> String {
        (value / 100).formatted(.percent.precision(.fractionLength(0)))
    }
    static var statusMemory: String { text("内存", ja: "メモリ", en: "Memory") }
    static func statusMemoryValue(used: Int64, total: Int64) -> String {
        let style = ByteCountFormatter.CountStyle.memory
        let usedText = ByteCountFormatter.string(fromByteCount: used, countStyle: style)
        let totalText = ByteCountFormatter.string(fromByteCount: total, countStyle: style)
        return text("已用 \(usedText) / \(totalText)", ja: "\(usedText) 使用 / \(totalText)", en: "\(usedText) used of \(totalText)")
    }
    static var statusUptime: String { text("开机时长", ja: "起動からの時間", en: "Uptime") }
    static var statusDeployed: String { text("上线时间", ja: "リリース日時", en: "Deployed") }
    static var statusDisk: String { text("磁盘", ja: "ディスク", en: "Disk") }
    static func statusDiskValue(available: Int64, total: Int64) -> String {
        let style = ByteCountFormatter.CountStyle.file
        let availableText = ByteCountFormatter.string(fromByteCount: available, countStyle: style)
        let totalText = ByteCountFormatter.string(fromByteCount: total, countStyle: style)
        return text("剩 \(availableText) / \(totalText)", ja: "残り \(availableText) / \(totalText)", en: "\(availableText) free of \(totalText)")
    }
    static func statusFailureTitle(_ failure: ServerStatusStore.Failure) -> String {
        switch failure {
        case .offline: text("这台设备没联网", ja: "この端末がネットにつながっていません", en: "This device is offline")
        case .notResponding: text("服务器没有响应", ja: "サーバーが応答していません", en: "The server isn't responding")
        case .refused: text("服务器拒绝了这次读取", ja: "サーバーが読み取りを拒否しました", en: "The server refused this request")
        }
    }
    static func statusFailureDetail(_ failure: ServerStatusStore.Failure, since: Date?, retrySeconds: Int) -> String {
        switch failure {
        case .offline:
            return text("连上网络后会自动再查", ja: "ネットにつながると自動でもう一度確認します", en: "It checks again on its own once you're back online")
        case .refused:
            return text("可能需要重新登录。每 \(retrySeconds) 秒自动再查一次", ja: "サインインし直す必要があるかもしれません。\(retrySeconds) 秒ごとに自動で確認します", en: "You may need to sign in again. Checking again every \(retrySeconds) seconds")
        case .notResponding:
            guard let since else {
                return text("每 \(retrySeconds) 秒自动再查一次", ja: "\(retrySeconds) 秒ごとに自動で確認します", en: "Checking again every \(retrySeconds) seconds")
            }
            let time = since.formatted(date: .omitted, time: .shortened)
            return text("从 \(time) 起连不上，每 \(retrySeconds) 秒自动再查一次", ja: "\(time) からつながりません。\(retrySeconds) 秒ごとに自動で確認します", en: "Unreachable since \(time). Checking again every \(retrySeconds) seconds")
        }
    }
    static var statusLastHealthy: String { text("上次全部正常", ja: "前回すべて正常", en: "Last all normal") }
    static func statusMoment(_ date: Date, now: Date) -> String {
        Calendar.current.isDate(date, inSameDayAs: now)
            ? date.formatted(date: .omitted, time: .shortened)
            : date.formatted(date: .abbreviated, time: .shortened)
    }
    static func statusCheckedAt(_ date: Date, everySeconds: Int) -> String {
        let time = date.formatted(date: .omitted, time: .standard)
        return text("\(time) 查的，页面开着时每 \(everySeconds) 秒自动更新", ja: "\(time) に確認。開いている間 \(everySeconds) 秒ごとに更新", en: "Checked at \(time). Updates every \(everySeconds) seconds while open")
    }
}
