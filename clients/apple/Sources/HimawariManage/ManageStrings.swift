import Foundation
import HimawariCore
import HimawariDesign

enum ManageLanguage: String {
    case zh
    case ja
    case en

    static var current: ManageLanguage {
        ManageLanguage(rawValue: String(Locale.preferredLanguages.first?.prefix(2) ?? "")) ?? .zh
    }
}

enum M {
    static func text(_ zh: String, ja: String, en: String) -> String {
        switch ManageLanguage.current {
        case .zh: zh
        case .ja: ja
        case .en: en
        }
    }

    static var memoryTitle: String { text("记忆", ja: "記憶", en: "Memory") }
    static var search: String { text("搜索", ja: "検索", en: "Search") }
    static var searchPrompt: String { text("搜记住的事", ja: "覚えていることを検索", en: "Search memories") }
    static var searchFailed: String { text("现在搜不了，稍后再试", ja: "いまは検索できません。あとでもう一度", en: "Search isn't available right now. Try again later") }
    static func noSearchResults(_ query: String) -> String { text("没有找到“\(query)”", ja: "「\(query)」は見つかりません", en: "Nothing found for “\(query)”") }
    static var nothingRemembered: String {
        text("还没有记住的事", ja: "まだ覚えていることはありません", en: "Nothing remembered yet")
    }
    static var topicEmpty: String { text("这一类没有记忆了", ja: "この分類の記憶はもうありません", en: "Nothing left in this category") }
    static var loadFailed: String {
        text("没读到，下拉再试一次", ja: "読み込めませんでした。引っ張ってもう一度", en: "Couldn't load. Pull to try again")
    }
    static var inferred: String { text("从记录看出来的", ja: "記録から読み取りました", en: "Inferred from records") }

    static var stopRun: String { text("停下这次回答", ja: "この返事を止める", en: "Stop this answer") }
    static var stopBackground: String { text("停下后台在办的事", ja: "バックグラウンドの用事を止める", en: "Stop background work") }
    static var chooseOption: String { text("选这一项", ja: "これを選ぶ", en: "Choose this") }
    static var done: String { text("完成", ja: "完了", en: "Done") }
    static var herPage: String { text("Himawari", ja: "Himawari", en: "Himawari") }
    static var lookTitle: String { text("样子", ja: "見た目", en: "Look") }
    static var changeLook: String { text("换样子", ja: "見た目を変える", en: "Change look") }
    static var lookNotChanged: String { text("没换成，看一下网络再点一次", ja: "変えられませんでした。通信を確かめて、もう一度", en: "Couldn't change it. Check your connection and tap again") }
    static var firstLookTitle: String { text("Himawari 长什么样？", ja: "Himawari の見た目は？", en: "What does Himawari look like?") }
    static var lookFromPhoto: String { text("拍一样东西，让它活过来", ja: "身の回りのものを撮って動き出させる", en: "Snap Something and Bring It to Life") }
    static var lookMore: String { text("更多", ja: "その他", en: "More") }
    static var lookDelete: String { text("删掉这个样子", ja: "この見た目を削除", en: "Delete This Look") }
    static var lookDeleteDetail: String { text("删了就找不回来了，它会变回向日葵。", ja: "削除すると元に戻せません。見た目はひまわりに戻ります。", en: "You can't get it back. Himawari goes back to the sunflower.") }
    static var lookAim: String { text("对准一样东西", ja: "ひとつのものに向けて", en: "Point at one thing") }
    static var lookChooseAPhoto: String { text("选一张照片", ja: "写真を選ぶ", en: "Choose a Photo") }
    static var lookThisOne: String { text("就是框里这样？按一下，它就活过来", ja: "枠の中のこれ？ 押すと動き出します", en: "This one? Tap the button to bring it to life") }
    static var lookWhichOne: String { text("点一下你要的那样，再按按钮", ja: "ほしいものをタップして、ボタンを押して", en: "Tap the one you want, then the button") }
    static var lookReading: String { text("正在找照片里的东西…", ja: "写真の中を見ています…", en: "Looking at the photo…") }
    static var lookDrawing: String { text("正在活过来…", ja: "動き出すところです…", en: "Coming to life…") }
    static var lookHello: String { text("嗨，是我。\n以后我就长这样？", ja: "やあ、わたしだよ。\nこれからこの姿でいい？", en: "Hi, it's me.\nShall I look like this from now on?") }
    static var lookKeep: String { text("就它", ja: "これにする", en: "Keep It") }
    static var lookAnother: String { text("换一样拍", ja: "別のものを撮る", en: "Try Something Else") }
    static var lookTryAgain: String { text("再试一次", ja: "もう一度", en: "Try Again") }
    static var lookShutter: String { text("拍", ja: "撮影", en: "Take Photo") }
    static var lookStart: String { text("让它活过来", ja: "動き出させる", en: "Bring It to Life") }
    static var lookAlbum: String { text("从相册选", ja: "写真から選ぶ", en: "Choose from Photos") }
    static func lookThing(_ number: Int) -> String { text("第 \(number) 样东西", ja: "\(number) つ目のもの", en: "Thing \(number)") }
    static var lookPhoto: String { text("你拍的照片", ja: "撮った写真", en: "Your photo") }
    static var lookLiving: String { text("活过来的样子", ja: "動き出した姿", en: "The look that came to life") }
    static var lookCamera: String { text("相机画面", ja: "カメラの映像", en: "Camera view") }
    static var lookNoCamera: String { text("相机现在用不了，可以从相册选一张", ja: "いまカメラを使えません。写真から選べます", en: "The camera isn't available. Choose from your photos instead") }
    static var lookCameraOff: String { text("还没让 Himawari 用相机。去设置里打开，或者从相册选一张", ja: "カメラが許可されていません。設定で許可するか、写真から選んでください", en: "Himawari can't use the camera yet. Turn it on in Settings, or choose from your photos") }
    static var lookOpenSettings: String { text("去设置", ja: "設定を開く", en: "Open Settings") }
    static func lookAsk(_ company: String) -> String {
        text(
            "只把框里这样东西发给 \(company) 的画图模型，旁边的都不发。画完，我们这边就删掉照片。",
            ja: "枠の中のものだけを \(company) の画像モデルに送ります。まわりは送りません。描き終わったら、こちらに残る写真は消します。",
            en: "Only the thing in the frame goes to \(company)'s image model, nothing around it. Once it's drawn, we delete the photo on our side."
        )
    }
    static var lookAgree: String { text("同意，让它活过来", ja: "同意して動き出させる", en: "Agree and Bring It to Life") }
    static var lookDecline: String { text("不了", ja: "やめておく", en: "Not Now") }
    static var lookFace: String { text("照片里有人脸，所以没有发出去。换一张没有人的，宠物、玩具、自己画的画都行", ja: "人の顔が写っているので送りませんでした。人のいない写真にしてください。ペット、おもちゃ、自分の絵なら大丈夫です", en: "There's a face in this photo, so it wasn't sent. Try one without people. Pets, toys and your own drawings all work") }
    static func lookProblem(_ problem: LookProblem) -> String {
        switch problem {
        case .face: lookFace
        case .nothingThere: text("没认出一样东西。离近一点，让它和背景分开", ja: "ものを見分けられませんでした。近づいて、背景から離してみてください", en: "Couldn't make out one thing. Move closer and set it apart from the background")
        case .unreadable: text("这张照片打不开，换一张", ja: "この写真は開けません。別の写真にしてください", en: "This photo can't be opened. Try another")
        case .offline: text("没连上，照片还在，再试一次就行", ja: "つながりませんでした。写真は残っています。もう一度どうぞ", en: "Couldn't connect. Your photo is still here, so just try again")
        case .busy: text("上一个还在画，等几秒再试", ja: "前のものをまだ描いています。数秒待ってからもう一度", en: "The last one is still being drawn. Try again in a few seconds")
        case .monthUsedUp: text("这 30 天画图的钱用完了，做过的样子都还能换", ja: "この 30 日の画像の予算を使い切りました。作った見た目には変えられます", en: "The 30-day drawing budget is used up. You can still switch to looks you've made")
        case .unavailable: text("现在画不了，做过的样子都还能换", ja: "いまは描けません。作った見た目には変えられます", en: "Drawing isn't available right now. You can still switch to looks you've made")
        case .notDrawn, .left: text("这次没画好，再试一次", ja: "うまく描けませんでした。もう一度どうぞ", en: "It didn't come out this time. Try again")
        case let .notAllowed(refusal): lookRefused(refusal)
        }
    }
    private static func lookRefused(_ refusal: LookRefusal?) -> String {
        switch refusal {
        case .someoneElses: text("这是别人画的角色，不能拿来用。换一样你自己的，比如天天用的杯子，或者你自己画的小动物", ja: "これはほかの人のキャラクターなので使えません。毎日使うカップや、自分で描いた絵はどうでしょう", en: "This character belongs to someone else, so it can't be used. Try your everyday mug, or one you've drawn yourself")
        case .realPerson: text("这像是真人，不能拿来画。换成宠物、玩具或者你自己画的画", ja: "実在の人のように見えるので描けません。ペットやおもちゃ、自分の絵にしてください", en: "This looks like a real person, so it can't be drawn. Try a pet, a toy or your own drawing")
        case .sexual: text("这样东西带着色情的意思，不能画。换成桌上的一样小东西试试", ja: "性的なものは描けません。机の上の小物で試してください", en: "This one is sexual, so it can't be drawn. Try a small thing from your desk")
        case .gory: text("这样东西有血腥的样子，不能画。换成桌上的一样小东西试试", ja: "血なまぐさいものは描けません。机の上の小物で試してください", en: "This one is gory, so it can't be drawn. Try a small thing from your desk")
        case nil: text("这样东西不能画，换一样试试，比如杯子、盆栽或者玩具", ja: "これは描けません。カップ、鉢植え、おもちゃなどで試してください", en: "This one can't be drawn. Try a mug, a plant or a toy")
        }
    }
    static var firstLookDone: String { text("就这个", ja: "これにする", en: "This One") }
    static var appearanceTitle: String { text("外观", ja: "外観", en: "Appearance") }
    static func appearanceName(_ choice: AppearanceChoice) -> String {
        switch choice {
        case .system: text("跟随系统", ja: "システム設定に合わせる", en: "System")
        case .light: text("浅色", ja: "ライト", en: "Light")
        case .dark: text("深色", ja: "ダーク", en: "Dark")
        }
    }
    static var bubbleColorTitle: String { text("气泡颜色", ja: "吹き出しの色", en: "Bubble Color") }
    static var chatTextTitle: String { text("聊天文字", ja: "チャットの文字", en: "Chat Text") }
    static var chatFontSection: String { text("字体", ja: "フォント", en: "Font") }
    static var chatSizeSection: String { text("字号", ja: "文字サイズ", en: "Text Size") }
    static var chatFontSystem: String { text("系统", ja: "システム", en: "System") }
    static var chatFontSerif: String { text("衬线", ja: "明朝体", en: "Serif") }
    static var chatFontSystemDetail: String { text("SF Pro · 苹方 · 冬青黑体", ja: "SF Pro・苹方・ヒラギノ角ゴ", en: "SF Pro · PingFang · Hiragino Sans") }
    static var chatFontSerifDetail: String { text("New York · 思源宋体 · 思源明朝", ja: "New York・Noto Serif SC・Noto Serif JP", en: "New York · Noto Serif SC · Noto Serif JP") }
    static var chatFontDefaultMark: String { text("（默认）", ja: "（デフォルト）", en: " (Default)") }
    static var chatFontOther: String { text("其他字体", ja: "その他のフォント", en: "Other Fonts") }
    static var chatFontOtherDetail: String { text("中文、日文用系统字补上", ja: "中国語と日本語はシステムフォントで表示", en: "Chinese and Japanese use the system font") }
    static func chatFontName(_ choice: ChatFontChoice) -> String {
        switch choice {
        case .system: chatFontSystem
        case .serif: chatFontSerif
        case let .family(name): name
        }
    }
    static func chatSizeName(_ step: Int) -> String {
        switch step {
        case 0: text("和系统一样", ja: "システムと同じ", en: "Same as System")
        case ..<0: text("小 \(-step) 档", ja: "\(-step) 段階小さく", en: "\(-step) Smaller")
        default: text("大 \(step) 档", ja: "\(step) 段階大きく", en: "\(step) Larger")
        }
    }
    static func chatTextValue(_ choice: ChatFontChoice, step: Int) -> String {
        "\(chatFontName(choice)) · \(chatSizeName(step))"
    }
    #if os(iOS)
    static var chatSizeCompared: String { text("比 iPhone 系统字号", ja: "iPhone のシステム文字サイズより", en: "Compared with iPhone text size") }
    static var chatSizeFooter: String { text("滑杆的填色从默认大小那一档起算。每换一档轻震一下，回到默认震得重一点。在 iPhone“设置 → 显示与亮度 → 文字大小”的基础上调，系统字号变了，聊天也跟着变。", ja: "塗りの起点がデフォルトの大きさです。1 段階ごとに軽く振動し、デフォルトに戻ると少し強く振動します。iPhone の「設定 → 画面表示と明るさ → テキストサイズ」を基準に調整するので、システムの文字サイズを変えるとチャットも変わります。", en: "The fill starts at the default size. Each step gives a light tap, and returning to the default gives a firmer one. It adjusts on top of iPhone Settings → Display & Brightness → Text Size, so the chat still follows the system size.") }
    #else
    static var chatSizeCompared: String { text("比默认字号", ja: "デフォルトの文字サイズより", en: "Compared with the default size") }
    static var chatSizeFooter: String { text("在聊天窗口按 ⌘+ 放大，⌘− 缩小，⌘0 回到默认。", ja: "チャットのウインドウで ⌘+ で拡大、⌘− で縮小、⌘0 でデフォルトに戻ります。", en: "In the chat window, press ⌘+ to zoom in, ⌘− to zoom out and ⌘0 for the default size.") }
    #endif
    static var chatPreviewZh: String { "明天下午 3 点左右开始下雨，傍晚 6 点前停。出门记得带伞。" }
    static var chatPreviewJa: String { "雨を避けるなら、14時半に出発すれば間に合います。" }
    static var chatPreviewEn: String { "Hi Ken, running about 10 minutes behind. See you soon!" }
    static var bubbleColorDefault: String { text("默认", ja: "デフォルト", en: "Default") }
    static func bubbleColorValue(_ preset: BubbleOwnerPreset?) -> String {
        preset.map(bubblePresetTitle) ?? bubbleColorDefault
    }
    static func bubblePresetTitle(_ preset: BubbleOwnerPreset) -> String {
        switch ManageLanguage.current {
        case .zh: preset.titleZh
        case .ja: preset.titleJa
        case .en: preset.titleEn
        }
    }
    static var settingsTitle: String { text("设置", ja: "設定", en: "Settings") }
    static var safetyAndPrivacyTitle: String { text("安全和隐私", ja: "安全とプライバシー", en: "Safety and Privacy") }
    static var safetyTitle: String { text("安全", ja: "安全", en: "Safety") }
    static var waitingForYou: String { text("等你点头", ja: "あなたの返事待ち", en: "Waiting for You") }
    static var allAhead: String { text("全部", ja: "すべて", en: "All") }
    static var nothingSoon: String { text("这两天没有", ja: "この 2 日はありません", en: "Nothing in the next two days") }
    static var aheadEmpty: String { text("后面没有排着的事", ja: "この先の予定はありません", en: "Nothing Coming Up") }
    static var doneToday: String { text("今天办完的", ja: "今日できたこと", en: "Done Today") }
    static var canUndo: String { text("能撤回", ja: "取り消せます", en: "Can be undone") }
    static func moreChanges(_ count: Int) -> String { text("还改了 \(count) 处", ja: "ほか \(count) 件の変更", en: "\(count) more changes") }
    static var underWay: String { text("正在做", ja: "進行中", en: "In Progress") }
    static var handledApprovals: String { text("你答复过的", ja: "返事したもの", en: "What You Answered") }
    static var pastTitle: String { text("以前的", ja: "これまで", en: "Earlier") }
    static var pastLink: String { text("以前办的", ja: "これまでにしたこと", en: "What Was Done Before") }
    static var pastMatters: String { text("交代的事", ja: "頼んだこと", en: "What You Asked") }
    static var pastChanges: String { text("改动", ja: "変更", en: "Changes") }
    static var tasksUnread: String { text("有一部分没读出来", ja: "一部を読み込めませんでした", en: "Some of This Couldn't Be Read") }
    static var comingUp: String { text("接下来", ja: "このあと", en: "Coming Up") }
    static var nothingNowDetail: String { text("说一声“明早 8 点提醒我…”，就会排在这里", ja: "「明日の朝 8 時に知らせて…」と言えば、ここに並びます", en: "Say “Remind me at 8 tomorrow…” and it will show up here") }
    static var nothingNow: String { text("现在没有事", ja: "いまは何もありません", en: "Nothing right now") }
    static var personalizationTitle: String { text("个性化", ja: "パーソナライズ", en: "Personalization") }
    static var voiceTitle: String { text("语音", ja: "音声", en: "Voice") }
    static var dataAndAppsTitle: String { text("数据和应用", ja: "データとアプリ", en: "Data and Apps") }
    static var yourDataTitle: String { text("你的数据", ja: "あなたのデータ", en: "Your Data") }
    static var rememberNew: String { text("记住新的事", ja: "新しいことを覚える", en: "Remember new things") }
    static var takeAndBring: String { text("带走和搬进来", ja: "持ち出しと取り込み", en: "Take Out and Bring In") }
    static var removeData: String { text("删掉", ja: "削除", en: "Delete") }
    static var deleteRecords: String { text("删掉感知到的记录", ja: "感知した記録を削除", en: "Delete sensed records") }
    static var phoneAlerts: String { text("iPhone 的通知", ja: "iPhone の通知", en: "iPhone Notifications") }
    static var phoneAlertsOn: String { text("开着", ja: "オン", en: "On") }
    static var phoneAlertsOff: String { text("关着", ja: "オフ", en: "Off") }
    static var alertsOffDetail: String {
        text(
            "Himawari 的消息不会响，要你同意的事也收不到提醒。",
            ja: "Himawari のメッセージは鳴らず、あなたの承認が必要なことも通知されません。",
            en: "Himawari's messages won't alert you, and you won't be reminded about things that need your approval.")
    }
    static var openIPhoneSettings: String { text("去 iPhone 设置", ja: "iPhone の設定を開く", en: "Open iPhone Settings") }
    static var nameRow: String { text("怎么称呼你", ja: "呼び方", en: "What to call you") }
    static var modelRow: String { text("模型", ja: "モデル", en: "Model") }
    static var onThisIPhone: String { text("这台 iPhone 上的", ja: "この iPhone", en: "On This iPhone") }
    static var accountsAndApps: String { text("账号和应用", ja: "アカウントとアプリ", en: "Accounts and Apps") }
    static var phoneFilesTitle: String { text("文件", ja: "ファイル", en: "Files") }
    static var phoneFilesSwitch: String { text("让 Himawari 找你的文件", ja: "Himawari にファイルを探させる", en: "Let Himawari Find Your Files") }
    static var phoneFilesOff: String { text("关着时它看不到任何文件，手机里读过的字也不留。文件本身不动。", ja: "オフの間はどのファイルも見えず、読み取った文字も残しません。ファイルはそのままです。", en: "While this is off it can't see any file, and words already read on this iPhone are deleted. The files themselves are untouched.") }
    static var phoneFolders: String { text("能找的文件夹", ja: "探せるフォルダ", en: "Folders It Can Look In") }
    static var phoneFoldersNote: String { text("没列出来的，它看不到。", ja: "ここにないものは見えません。", en: "It can't see anything that isn't listed.") }
    static var phoneFolderAdd: String { text("添加文件夹", ja: "フォルダを追加", en: "Add Folder") }
    static var phoneFolderChangesNote: String { text("存新文件不问。改原来的会先留一份，能撤回。删文件每次都问。", ja: "新しいファイルの保存は確認しません。元のファイルを変えるときは控えを残し、元に戻せます。削除は毎回確認します。", en: "Saves new files without asking. Before changing a file it keeps a copy, so you can undo. Always asks before deleting.") }
    static var phoneFolderDrop: String { text("不再让 Himawari 看", ja: "Himawari に見せるのをやめる", en: "Stop Letting Himawari See It") }
    static var phoneFolderDropNote: String { text("文件本身不动。", ja: "ファイルはそのままです。", en: "The files themselves are untouched.") }
    static func phoneFolderCount(_ count: Int) -> String { text("\(count) 个文件夹", ja: "フォルダ \(count) 件", en: count == 1 ? "1 folder" : "\(count) folders") }
    static var phoneFilesValueOff: String { text("关着", ja: "オフ", en: "Off") }
    @Sendable static func phoneFolderName(_ place: ChosenFolder.Place) -> String {
        switch place {
        case .wholeCloudDrive: text("iCloud 云盘", ja: "iCloud Drive", en: "iCloud Drive")
        case .wholeDevice: text("我的 iPhone", ja: "この iPhone 内", en: "On My iPhone")
        case let .named(name): name
        }
    }
    static func phoneFolderProblem(_ problem: PhoneFoldersStore.Problem) -> String {
        switch problem {
        case .unread: text("现在读不出你选过哪些文件夹，下拉再试一次", ja: "選んだフォルダを読み込めませんでした。引っ張ってもう一度", en: "Couldn't read which folders you chose. Pull to try again")
        case .notAdded: text("这个文件夹没加上，再选一次", ja: "このフォルダを追加できませんでした。もう一度選んでください", en: "Couldn't add that folder. Choose it again")
        case .notKept: text("没改成，再试一次", ja: "変更できませんでした。もう一度", en: "Couldn't make the change. Try again")
        }
    }
    static var otherAgents: String { text("其他 agent", ja: "ほかの agent", en: "Other Agents") }
    static var accessReads: String { text("只能看", ja: "見るだけ", en: "Can view") }
    static var accessReadsAndChanges: String { text("能看能改", ja: "見る・変更", en: "Can view and change") }
    static var accessReadsAndSends: String { text("能看、能发", ja: "見る・送信", en: "Can view and send") }
    static var accessChanges: String { text("只能改", ja: "変更だけ", en: "Can change") }
    static func access(_ access: OwnerAccess) -> String? {
        if access.reads && access.sends { return accessReadsAndSends }
        if access.reads && access.changes { return accessReadsAndChanges }
        if access.reads { return accessReads }
        return access.changes ? accessChanges : nil
    }
    static var handItOver: String { text("把东西交给 Himawari", ja: "Himawari に渡す", en: "Hand Things to Himawari") }
    static var devicesTitle: String { text("设备", ja: "デバイス", en: "Devices") }
    static var passkeyTitle: String { text("通行密钥", ja: "パスキー", en: "Passkey") }
    static var passkeyCreate: String { text("创建通行密钥", ja: "パスキーを作成", en: "Create Passkey") }
    static var passkeyCreated: String { text("已创建", ja: "作成済み", en: "Created") }
    static var passkeyExplain: String {
        text("随 iCloud 钥匙串同步，你的其他 iPhone 和 Mac 也能用它登录。", ja: "iCloud キーチェーンで同期され、ほかの iPhone や Mac でもサインインできます。", en: "Syncs with iCloud Keychain so your other iPhone and Mac can sign in with it.")
    }
    static var passkeyFailed: String { text("没能创建通行密钥，请稍后再试。", ja: "パスキーを作成できませんでした。しばらくしてからもう一度お試しください。", en: "Couldn’t create the passkey. Try again later.") }
    static var nameTitle: String { text("你的称呼", ja: "呼び名", en: "What Himawari calls you") }
    static var namePlaceholder: String { text("比如 Andy", ja: "例：Andy", en: "For example, Andy") }
    static var nameFooter: String {
        let limit = PersonalStore.nameLimit
        return text("留空就不用称呼，最多 \(limit) 个字。", ja: "空欄なら呼び名なし。\(limit) 文字まで。", en: "Leave empty for no name. Up to \(limit) characters.")
    }
    static var nameUnset: String { text("未设置", ja: "未設定", en: "Not set") }
    static var modelSearch: String { text("搜索模型或供应商", ja: "モデルか提供元を検索", en: "Search models or providers") }
    static func modelNotFound(_ query: String) -> String {
        text("没有找到“\(query)”", ja: "「\(query)」は見つかりません", en: "No results for “\(query)”")
    }
    static var modelNotFoundDetail: String {
        text("检查拼写，或换个模型名、供应商名试试。", ja: "つづりを確かめるか、別のモデル名や提供元で試してください。", en: "Check the spelling, or try another model or provider.")
    }
    static func modelPrice(_ price: ChatModel.Price) -> String {
        "\(dollars(price.input)) / \(dollars(price.output))"
    }
    static func modelPriceSpoken(_ price: ChatModel.Price) -> String {
        text("输入 \(dollars(price.input))，输出 \(dollars(price.output))", ja: "入力 \(dollars(price.input))、出力 \(dollars(price.output))", en: "Input \(dollars(price.input)), output \(dollars(price.output))")
    }
    private static func dollars(_ value: Double) -> String {
        let cents = value == 0 || value >= 0.01
        return "$" + String(format: cents ? "%.2f" : "%.2g", value)
    }
    static var priceNote: String {
        text("价格是每百万 token 的标价（输入 / 输出），套餐内不另外扣费。", ja: "価格は 100 万トークンあたりの定価（入力 / 出力）。プラン内なら追加料金はかかりません。", en: "List prices per million tokens (input / output). No extra cost inside a paid plan.")
    }
    static var refusedTitle: String { text("暂时用不了", ja: "いまは使えない", en: "Unavailable for now") }
    static func refusalReason(_ refusal: ModelRefusal) -> String {
        switch refusal {
        case .keyRejected: text("供应商不认这个密钥", ja: "提供元がこのキーを受け付けません", en: "The provider doesn't accept this key")
        case .quotaExceeded: text("要付费或额度用完了", ja: "支払いが必要か、枠を使い切りました", en: "Payment is needed or the quota is used up")
        case .refused: text("供应商拒绝使用（常见是套餐到期或没开通）", ja: "提供元が利用を拒否（よくあるのはプランの期限切れか未契約）", en: "The provider refused (often an ended or missing plan)")
        case .gone: text("供应商已不再提供这个模型", ja: "提供元がこのモデルの提供をやめました", en: "The provider no longer offers this model")
        }
    }
    static func refusalShort(_ refusal: ModelRefusal) -> String {
        switch refusal {
        case .keyRejected: text("密钥不对", ja: "キーが無効", en: "key rejected")
        case .quotaExceeded: text("要付费或额度用完", ja: "支払いか枠切れ", en: "payment or quota")
        case .refused: text("拒绝使用", ja: "利用拒否", en: "refused")
        case .gone: text("模型已下架", ja: "提供終了", en: "model gone")
        }
    }
    static func topUpAtProvider(_ provider: String) -> String {
        text(
            "去 \(provider) 那里充值或调高花费上限，也可以等它发下一期额度。",
            ja: "\(provider) でチャージするか利用上限を上げてください。次の枠が付与されるのを待っても大丈夫です。",
            en: "Add credit or raise the spend limit at \(provider), or wait for its next allowance."
        )
    }
    static var fixAtProvider: String { text("去供应商那里处理", ja: "提供元で対処する", en: "Fix it with the provider") }
    static var refusedReturns: String {
        text("处理好以后不用做别的，它们会自己回到列表里。", ja: "対処したら何もしなくて大丈夫です。自動でリストに戻ります。", en: "Nothing else to do once it's fixed. They return to the list on their own.")
    }
    static func refusedNote(_ refused: ChatModel.Unavailable) -> String {
        let what = refused.reason == .quotaExceeded && refused.link == nil ? topUpAtProvider(refused.provider) : nil
        return [refusalReason(refused.reason) + text("。", ja: "。", en: "."), what, refusedReturns].compactMap { $0 }.joined(separator: text("", ja: "", en: " "))
    }
    static var modelRefused: String { text("用不了", ja: "使えません", en: "Unavailable") }
    static var refusedStatus: String { text("状态", ja: "状態", en: "Status") }
    static func refusedStatusValue(_ refused: ChatModel.Unavailable) -> String {
        text(
            "用不了 · \(refused.provider) \(refusalShort(refused.reason))（\(refused.httpStatus)）",
            ja: "使えません・\(refused.provider) \(refusalShort(refused.reason))（\(refused.httpStatus)）",
            en: "Unavailable · \(refused.provider) \(refusalShort(refused.reason)) (\(refused.httpStatus))"
        )
    }
    static var refusedFound: String { text("发现", ja: "確認", en: "Found") }
    static var refusedChecked: String { text("上次复查", ja: "前回の確認", en: "Last checked") }
    static var refusedChecking: String { text("正在查…", ja: "確認中…", en: "Checking…") }
    static var providerWords: String { text("供应商原话", ja: "提供元の原文", en: "Provider's words") }
    static var recheckNow: String { text("现在再查一次", ja: "いまもう一度確認", en: "Check again now") }
    static func clockTime(_ date: Date) -> String {
        date.formatted(.dateTime.month(.twoDigits).day(.twoDigits).hour().minute().locale(locale))
    }
    static var thinkingTitle: String { text("推理强度", ja: "推論の強さ", en: "Reasoning effort") }
    static var thinkingFixed: String { text("这个模型不能设", ja: "このモデルでは設定できません", en: "Can't be set for this model") }
    static var thinkingNote: String {
        text("只列这个模型真能设的档位。从下一条消息起生效。", ja: "このモデルで実際に設定できる段階だけを表示します。次のメッセージから使います。", en: "Only the levels this model really has. Applies from your next message.")
    }
    static func thinkingLevel(_ level: String) -> String {
        switch level {
        case "off": text("关闭", ja: "オフ", en: "Off")
        case "minimal": text("最低", ja: "最小", en: "Minimal")
        case "low": text("低", ja: "低", en: "Low")
        case "medium": text("标准", ja: "標準", en: "Standard")
        case "high": text("高", ja: "高", en: "High")
        case "xhigh": text("很高", ja: "非常に高", en: "Very high")
        case "max": text("最高", ja: "最大", en: "Maximum")
        default: level
        }
    }
    static func modelName(_ model: ChatModel) -> String {
        model.automatic == true ? automatic : model.name
    }
    static var automatic: String { text("自动", ja: "自動", en: "Auto") }
    static func automaticNow(_ name: String) -> String {
        text("现在用 \(name)", ja: "いまは \(name)", en: "Using \(name)")
    }
    static var modelJobsTitle: String { text("哪种活用哪个模型", ja: "どの作業にどのモデルか", en: "Which model does what") }
    static var chatJobsTitle: String { text("接着聊天做的，都用同一个", ja: "会話の続きとしてすること：同じモデル", en: "Continuing the chat: one model for all") }
    static var ownJobsTitle: String { text("只看一份材料做的，按成绩选", ja: "一つの資料だけでできること：成績で選択", en: "Working from one piece of material: chosen by test results") }
    static var chatJobs: [String] {
        [
            text("回你的话", ja: "あなたへの返事", en: "Answering you"),
            text("后台自己跑的事", ja: "バックグラウンドの作業", en: "Background work"),
            text("整理旧对话", ja: "過去の会話の整理", en: "Condensing old conversation"),
        ]
    }
    static func modelJob(_ job: String) -> String? {
        switch job {
        case "thread-title": text("起标题", ja: "タイトル付け", en: "Writing titles")
        case "episode-summary": text("写聊天小结", ja: "会話のまとめ", en: "Summarizing chats")
        case "memory-dream": text("整理记忆", ja: "記憶の整理", en: "Tidying memories")
        case "memory-cascade": text("改相关的记忆", ja: "関連する記憶の更新", en: "Updating related memories")
        case "acceptance": text("验收", ja: "仕上がりの確認", en: "Checking finished work")
        case "step-results": text("写每一步的结果", ja: "手順ごとの結果を書く", en: "Writing what each step found")
        case "research": text("分头查资料", ja: "手分けした調べもの", en: "Researching in parallel")
        default: nil
        }
    }
    static func examScore(_ exam: ModelJobs.Exam) -> String? {
        exam.standings.first.map { best in
            text("\(exam.questions) 道题答对 \(best.passed) 道", ja: "\(exam.questions) 問中 \(best.passed) 問正解", en: "\(best.passed) of \(exam.questions) right")
        }
    }
    static var notExamined: String { text("还没考，跟聊天用同一个", ja: "まだ試験なし。会話と同じモデル", en: "Not tested yet. Same model as chat") }
    static func examHeader(_ exam: ModelJobs.Exam) -> String {
        let questions = text("\(exam.questions) 道题", ja: "\(exam.questions) 問", en: "\(exam.questions) questions")
        guard let day = exam.finishedDate.map(shortDate) else { return questions }
        return text("\(questions)，\(day)考的", ja: "\(questions)、\(day)に試験", en: "\(questions), tested \(day)")
    }
    static func standingTime(_ standing: ModelJobs.Standing) -> String {
        let seconds = (standing.medianMs / 1000).formatted(.number.precision(.fractionLength(standing.medianMs < 10_000 ? 1 : 0)).locale(locale))
        return text("一次约 \(seconds) 秒", ja: "1 回約 \(seconds) 秒", en: "About \(seconds) s each")
    }
    static func standingScore(_ standing: ModelJobs.Standing) -> String {
        text("答对 \(standing.passed) 道", ja: "\(standing.passed) 問正解", en: "\(standing.passed) right")
    }
    static func examReason(_ exam: ModelJobs.Exam) -> String? {
        guard let name = exam.standings.first?.name else { return nil }
        return switch exam.reason {
        case "most_right": text("\(name) 对得最多。", ja: "\(name) がいちばん多く正解しました。", en: "\(name) got the most right.")
        case "as_right_and_faster": text("只差 1 道以内的算分不出高下，用更快的。", ja: "差が 1 問以内なら同じとみなし、速いほうを使います。", en: "Within one question counts as a tie, so the faster one is used.")
        case "as_right_and_cheaper": text("只差 1 道以内的算分不出高下。这件活没人在等，用更省的。", ja: "差が 1 問以内なら同じとみなします。待つ人がいない作業なので、安いほうを使います。", en: "Within one question counts as a tie. Nobody is waiting on this, so the cheaper one is used.")
        case "only_one": text("只考过这一款。", ja: "試験したのはこのモデルだけです。", en: "The only model tested so far.")
        default: nil
        }
    }
    static var whenRejected: String { text("不合格时", ja: "不合格のとき", en: "If the result fails its check") }
    static var redoneByChatModel: String { text("换聊天用的模型重做一次", ja: "会話のモデルでやり直します", en: "Redone once by the chat model") }
    static var aboutTitle: String { text("关于", ja: "このアプリについて", en: "About") }
    static var changelogTitle: String { text("更新内容", ja: "アップデート内容", en: "What's new") }
    static var changelogEmpty: String { text("还没有更新记录", ja: "まだ記録がありません", en: "No updates yet") }
    static var aboutVersion: String { text("版本", ja: "バージョン", en: "Version") }
    static var aboutServer: String { text("服务器", ja: "サーバー", en: "Server") }
    static var aboutService: String { text("服务", ja: "サービス", en: "Service") }
    static var aboutServiceNormal: String { text("正常", ja: "正常", en: "Normal") }
    static func aboutServiceWorks(except count: Int) -> String {
        text("能用，\(count) 处不正常", ja: "使えます（\(count) か所に問題）", en: count == 1 ? "Working, 1 issue" : "Working, \(count) issues")
    }
    static var aboutServiceCannotAnswer: String { text("现在不能回答", ja: "今は回答できません", en: "Can't answer right now") }
    static func aboutServiceModelWhy(_ code: String?) -> String {
        guard let code, code != "MODEL_ROUTE_UNREACHABLE", code != "MODEL_ROUTE_TIMEOUT", let reason = statusReason(code) else {
            return text("连不上模型，恢复后自动继续", ja: "モデルにつながりません。復旧すると自動で再開します", en: "Can't reach the model. It picks up on its own once it's back")
        }
        return reason
    }
    static func aboutServiceRecallPickWhy(_ code: String?) -> String {
        code == "JUDGMENT_TIMED_OUT"
            ? text("挑旧对话超时，这几轮没自动带上", ja: "過去の会話選びが時間切れになり、ここ数回は自動で添えられていません", en: "Picking past chats timed out, so recent replies went without them")
            : text("挑旧对话没答上来，这几轮没自动带上", ja: "過去の会話選びができず、ここ数回は自動で添えられていません", en: "Picking past chats failed, so recent replies went without them")
    }
    static var aboutLicenses: String { text("开源许可", ja: "オープンソースライセンス", en: "Open source licenses") }
    static var aboutNotConnected: String { text("没有连着", ja: "未接続", en: "Not connected") }
    static var tryAgain: String { text("再试一次", ja: "もう一度", en: "Try again") }
    static var placeWords: String { text("改这句话的去处", ja: "この言葉の扱いを変える", en: "Change where these words go") }
    static var allowancesTitle: String { text("不用再问", ja: "もう聞かないこと", en: "Don't Ask Again") }
    static var allowancesLoadFailed: String { text("读不到不用再问的事", ja: "読み込めません", en: "Couldn't Load This List") }
    static var allowancesEmptyTitle: String { text("还没有不用再问的事", ja: "まだありません", en: "Nothing Yet") }
    static var allowancesEmpty: String {
        text("同意时选“几天内”或“以后都行”，会列在这里", ja: "承認で「数日間」や「今後ずっと」を選ぶとここに並びます", en: "Choose “a few days” or “always” when you approve")
    }
    static var allowanceDaysTitle: String { text("“几天内都行”按几天算", ja: "「数日間」は何日", en: "How many days \"a few days\" lasts") }
    static func allowanceDaysValue(_ days: Int) -> String { text("\(days) 天", ja: "\(days)日", en: days == 1 ? "1 day" : "\(days) days") }
    static var allowanceDaysFailed: String { text("没改成，再试一次", ja: "変更できませんでした。もう一度試してください", en: "Couldn't change it. Try again") }
    static var revokeFailed: String { text("没撤掉，再试一次", ja: "取り消せませんでした。もう一度試してください", en: "Couldn't revoke. Try again") }
    static var allowancesFoot: String {
        text("要花钱时照样先问你。读过网页或邮件后也会再问，选过“以后都行”的登录网站除外。", ja: "お金を使う時は毎回確認します。ウェブやメールを読んだ後も確認しますが、「今後ずっと」を選んだログイン中のサイトは除きます。", en: "Himawari still asks before spending. It also asks after reading a web page or email, except for signed-in sites you always allow.")
    }
    static var allowancesBeforeActing: String { text("动手前等不等你", ja: "実行前に待つか", en: "Before Acting") }
    static var allowanceSubject: String { text("不用问你就能", ja: "聞かずにできること", en: "Can Do Without Asking") }
    static var allowanceHowLong: String { text("管多久", ja: "いつまで", en: "Lasts") }
    static var allowanceTask: String { text("哪件事", ja: "どの件", en: "Task") }
    static var allowanceChosen: String { text("你点的", ja: "選択した日", en: "You chose it") }
    static var allowanceAskAgain: String { text("以后先问我", ja: "今後は先に聞く", en: "Ask Me First From Now On") }
    static func allowanceTerm(_ term: OwnerAllowance.Term) -> String? {
        switch term {
        case .always: text("以后都行", ja: "今後ずっと", en: "Always")
        case .days: text("几天内都行", ja: "数日間", en: "For a Few Days")
        case .thisTask: text("这件事办完前都行", ja: "この件が終わるまで", en: "Until This Is Done")
        case .other: nil
        }
    }
    static func allowanceChosenOn(_ allowance: OwnerAllowance) -> String? {
        Timestamp.parse(allowance.createdAt).map(pairedDay)
    }
    static func allowanceNote(_ allowance: OwnerAllowance) -> String? {
        switch allowance.term {
        case .days:
            if let until = allowance.expiresAt.flatMap(Timestamp.parse).map(pairedDay) {
                return text("到 \(until)", ja: "\(until)まで", en: "Until \(until)")
            }
        case .thisTask:
            if let title = allowance.threadTitle { return title }
        case .always, .other:
            break
        }
        return allowanceChosenOn(allowance).map { text("\($0)你点的", ja: "\($0)に選択", en: "You chose on \($0)") }
    }
    static func allowanceLasts(_ allowance: OwnerAllowance) -> String {
        if allowance.term == .days, let note = allowance.expiresAt.flatMap(Timestamp.parse).map(pairedDay) {
            return text("到 \(note)", ja: "\(note)まで", en: "Until \(note)")
        }
        return allowanceTerm(allowance.term) ?? allowance.allowFor
    }


    static func inUse(signedIn date: Date?) -> String {
        guard let date else { return text("正在使用", ja: "使用中", en: "In use") }
        return text("正在使用 · \(pairedDay(date))登录", ja: "使用中 · \(pairedDay(date))にサインイン", en: "In use · Signed in \(pairedDay(date))")
    }
    static func thisDevice(_ kind: String) -> String {
        switch kind {
        case "mac": text("这台 Mac", ja: "この Mac", en: "This Mac")
        case "watch": text("这块手表", ja: "この Apple Watch", en: "This Apple Watch")
        default: thisIPhone
        }
    }
    static var otherDevices: String { text("其他设备", ja: "ほかのデバイス", en: "Other Devices") }
    static var remove: String { text("移除", ja: "削除", en: "Remove") }
    static func removeQuestion(_ name: String) -> String { text("移除“\(name)”？", ja: "“\(name)”を削除しますか？", en: "Remove “\(name)”?") }
    static var removeExplain: String { text("它会马上退出，要重新登录才能再用。", ja: "すぐにサインアウトされ、使うにはもう一度サインインが必要です。", en: "It will be signed out right away and must sign in again to be used.") }
    static var removeFailed: String { text("没移除成功", ja: "削除できませんでした", en: "Couldn’t remove it") }
    static var signOut: String { text("退出登录", ja: "サインアウト", en: "Sign Out") }
    static var signOutQuestion: String { text("退出登录？", ja: "サインアウトしますか？", en: "Sign out?") }
    static func signOutExplain(_ kind: String, unsent: Int?) -> String {
        let device = kind == "mac" ? "Mac" : "iPhone"
        var explain = text(
            "这台 \(device) 会从设备列表移除，本机的设备密钥会删掉。以后用通行密钥面容 ID 一下就能再登录。",
            ja: "この \(device) はデバイス一覧から削除され、本体のデバイス鍵も消去されます。あとでパスキーですぐにサインインし直せます。",
            en: "This \(device) will be removed from your devices and its device keys deleted. You can sign in again later with your passkey."
        )
        if let unsent, unsent > 0 {
            explain += text("还有 \(unsent) 条消息没发出去，会丢掉。", ja: "未送信のメッセージ \(unsent) 件は失われます。", en: " \(unsent) unsent messages will be lost.")
        }
        return explain
    }
    static var signOutFailed: String { text("没退出成功", ja: "サインアウトできませんでした", en: "Couldn’t sign out") }
    static var quietWhen: String { text("勿扰时段", ja: "おやすみ時間", en: "Quiet hours") }
    static var quietAtNight: String { text("开启勿扰时段", ja: "おやすみ時間をオン", en: "Turn On Quiet Hours") }
    static var quietOff: String { text("关闭勿扰时段", ja: "おやすみ時間をオフ", en: "Turn Off Quiet Hours") }
    static var quietFrom: String { text("开始", ja: "開始", en: "From") }
    static var quietTo: String { text("结束", ja: "終了", en: "Until") }
    static func quietNote(end: String) -> String {
        text(
            "这段时间里 Himawari 的消息不响，到 \(end) 再响。要你同意的事照样响，不然那件事会一直卡着。",
            ja: "この間は Himawari からの通知を鳴らさず、\(end) に鳴らします。あなたの同意が要ることは鳴ります。止まったままになるからです。",
            en: "During this time Himawari's messages stay silent until \(end). Things that need your OK still ring, or they would stay stuck."
        )
    }
    static var quietSayIt: String {
        text(
            "在主对话里说“晚上 11 点以后别推”也一样，会改到这里。别的什么时候推，由 Himawari 看事情定。",
            ja: "会話で「夜 11 時以降は通知しないで」と言っても同じで、ここに反映されます。それ以外にいつ通知するかは、Himawari が内容を見て決めます。",
            en: "Saying \"don't notify me after 11 pm\" in the chat does the same and shows up here. When else to notify, Himawari decides from what's going on."
        )
    }
    static var quietReadOnly: String {
        text(
            "这是在主对话里定的，不止一段，要改就在主对话里说。",
            ja: "会話で決めた複数の時間帯です。変えるときは会話で伝えてください。",
            en: "These were set in the chat and have more than one window. Say it in the chat to change them."
        )
    }
    static func quietSummary(_ hours: QuietHours) -> String {
        guard hours.enabled else { return text("勿扰时段没开", ja: "おやすみ時間はオフ", en: "Quiet hours off") }
        guard hours.editable, let start = ClockTime(hours.start), let end = ClockTime(hours.end) else {
            return text("按主对话里定的勿扰时段", ja: "会話で決めたおやすみ時間", en: "Quiet hours set in chat")
        }
        return text(
            "勿扰 \(start.shortText())–\(end.shortText())",
            ja: "おやすみ時間 \(start.shortText())–\(end.shortText())",
            en: "Quiet \(start.shortText())–\(end.shortText())"
        )
    }
    static var pauseMemory: String { text("暂停记忆", ja: "記憶を一時停止", en: "Pause memory") }
    static var resumeMemory: String { text("恢复记忆", ja: "記憶を再開", en: "Resume memory") }
    static var standby: String { text("待命", ja: "待機", en: "Standby") }
    static var standbyNote: String { text("喊“Himawari”就能说话。喊到之前，声音只留在手机里。", ja: "「Himawari」と呼べば話せます。呼ばれるまで、音は iPhone の中だけです。", en: "Say “Himawari” to talk. Until then, sound stays on this iPhone.") }
    static var standbyMeasured: String { text("App 自己量。没过线就写“还不灵”。", ja: "App が自分で測ります。基準に届かないと「まだ不安定」と出ます。", en: "Measured by the app. Below the bar, it says “not reliable yet”.") }
    static func standbyScene(_ scene: StandbyScene) -> String {
        switch scene {
        case .ears: text("戴耳机", ja: "イヤホン", en: "Headphones on")
        case .pocket: text("放兜里", ja: "ポケットの中", en: "In your pocket")
        case .table: text("放桌上", ja: "机の上", en: "On the table")
        }
    }
    static func standbyReading(_ reading: StandbyRecord.Reading) -> String {
        switch reading {
        case .notYet: text("真机还没量", ja: "まだ測っていません", en: "Not measured yet")
        case .notReliable: text("还不灵", ja: "まだ不安定", en: "Not reliable yet")
        case let .works(share): text("喊 100 次醒 \(Int((share * 100).rounded())) 次", ja: "100 回呼んで \(Int((share * 100).rounded())) 回起きます", en: "Wakes \(Int((share * 100).rounded())) of 100 times")
        }
    }
    static var listenAlways: String { text("一直听着", ja: "ずっと聞く", en: "Keep listening") }
    static var voiceprint: String { text("我的声纹", ja: "自分の声紋", en: "My voiceprint") }
    static var voiceprintKept: String { text("已录", ja: "登録済み", en: "Recorded") }
    static var voiceprintNone: String { text("没录", ja: "未登録", en: "Not recorded") }
    static var voiceprintOld: String { text("要重录", ja: "録り直しが必要", en: "Record again") }
    static var forgetVoiceprint: String { text("删掉我的声纹？", ja: "声紋を削除しますか？", en: "Delete your voiceprint?") }
    static var forgetVoiceprintConfirm: String { text("删掉", ja: "削除", en: "Delete") }
    static var forgetVoiceprintDetail: String {
        text(
            "删掉后 Himawari 认不出哪句是你说的，要用时再录一次",
            ja: "削除すると、どれがあなたの声か分からなくなります。必要なときにまた登録してください",
            en: "Himawari won't be able to tell which words are yours until you record it again"
        )
    }

    static var close: String { text("关闭", ja: "閉じる", en: "Close") }
    static var howKnown: String { text("怎么知道的", ja: "どうして知っているか", en: "How I know") }
    static var lastUsed: String { text("上次用它", ja: "最後に使ったとき", en: "Last used") }
    static var neverUsed: String { text("还没用过。", ja: "まだ使っていません。", en: "Not used yet.") }
    static var delete: String { text("删除", ja: "削除", en: "Delete") }
    static var edit: String { text("改一改", ja: "直す", en: "Edit") }
    static var save: String { text("存", ja: "保存", en: "Save") }
    static var actionFailed: String { text("没办成，再试一次", ja: "できませんでした。もう一度", en: "That didn't go through. Try again") }
    static var confirmDelete: String {
        let days = ClientCapabilities.memoryTrashDays
        return text("删除这条记忆，进回收站，\(days) 天内能恢复", ja: "この記憶を削除してごみ箱へ。\(days)日以内なら戻せます", en: "Delete this memory. It goes to Trash and can be restored for \(days) days")
    }
    static var rememberedOn: String { text("记下", ja: "記憶した日", en: "Remembered") }
    static var openLatestMemory: String { text("看改过的那条", ja: "変更後の記憶を見る", en: "See the Newer Memory") }
    static var previousVersions: String { text("以前的版本", ja: "以前の版", en: "Earlier versions") }
    static var useThisVersion: String { text("用这版", ja: "この版にする", en: "Use this") }
    static var confirmRestoreVersion: String { text("把这条记忆改回以前的版本", ja: "この記憶を以前の版に戻す", en: "Change this memory back to an earlier version") }
    static var trashTitle: String { text("回收站", ja: "ごみ箱", en: "Trash") }
    static func memoryCount(_ count: Int) -> String { text("\(count) 条", ja: "\(count) 件", en: "\(count)") }
    static var recover: String { text("恢复", ja: "戻す", en: "Restore") }
    static var confirmRecover: String { text("恢复这条记忆", ja: "この記憶を戻す", en: "Restore this memory") }
    static func trashedLine(_ trashed: Date, daysLeft: Int) -> String {
        text(
            "\(pairedDay(trashed))不要的 · 还剩 \(daysLeft) 天",
            ja: "\(pairedDay(trashed))に削除 · 残り\(daysLeft)日",
            en: "Removed \(pairedDay(trashed)) · \(daysLeft) \(daysLeft == 1 ? "day" : "days") left"
        )
    }
    static var trashFoot: String {
        let days = ClientCapabilities.memoryTrashDays
        return text("\(days) 天后自动删掉。", ja: "\(days)日後に自動で消えます。", en: "Deleted for good after \(days) days.")
    }
    static var recentTidyUps: String { text("最近的整理", ja: "最近の整理", en: "Recent tidy-ups") }
    static var noTidyUps: String { text("最近没有整理过", ja: "最近の整理はありません", en: "No recent tidy-ups") }
    static func batchRow(_ batch: MemoryChangeBatch) -> String {
        let day = Timestamp.parse(batch.finishedAt).map(pairedDay) ?? ""
        switch batch.kind {
        case .cascade:
            let count = batch.writes.count
            if count == 0 {
                let check = batch.unsure.count + batch.stale.count
                return text("\(day) · 有 \(check) 条要你看看", ja: "\(day) · 確認してほしいもの \(check) 件", en: "\(day) · \(check) to check")
            }
            return text("\(day) · 顺带改了 \(count) 条", ja: "\(day) · ついでに \(count) 件直しました", en: "\(day) · Also changed \(count)")
        case .dream:
            let trashed = batch.trashedCount
            if trashed > 0 {
                return text("\(day) · 夜里整理 · 作废 \(trashed) 条", ja: "\(day) · 夜の整理 · \(trashed) 件を無効に", en: "\(day) · Nightly tidy-up · \(trashed) removed")
            }
            return text("\(day) · 夜里整理 · \(batch.writes.count) 条", ja: "\(day) · 夜の整理 · \(batch.writes.count) 件", en: "\(day) · Nightly tidy-up · \(batch.writes.count)")
        }
    }
    static func batchTitle(_ kind: MemoryChangeBatch.Kind) -> String {
        switch kind {
        case .cascade: text("顺带改的记忆", ja: "ついでに直した記憶", en: "Related changes")
        case .dream: text("夜里的整理", ja: "夜の整理", en: "Nightly tidy-up")
        }
    }
    static var batchChanged: String { text("改了什么", ja: "変えたこと", en: "What changed") }
    static var batchUnsure: String { text("拿不准，没动", ja: "迷ったので触れていません", en: "Not sure, left as is") }
    static var batchStale: String { text("可能已经过时", ja: "古くなったかもしれません", en: "Might be out of date") }
    static func batchAction(_ action: MemoryChangeBatch.Item.Action) -> String {
        switch action {
        case .created: text("新记下", ja: "新しく記憶", en: "Added")
        case .updated: text("改了", ja: "直しました", en: "Changed")
        case .trashed: text("作废", ja: "無効に", en: "Removed")
        case .unsure: text("拿不准", ja: "迷い中", en: "Not sure")
        case .stale: text("可能过时", ja: "古いかも", en: "Maybe outdated")
        }
    }
    static func batchBefore(_ before: String) -> String {
        text("原来是：\(before)", ja: "元は：\(before)", en: "Was: \(before)")
    }
    static func batchBecause(_ because: MemoryChangeBatch.Because) -> String? {
        guard let text = because.text else { return nil }
        return because.trashed
            ? M.text("因为刚作废了：\(text)", ja: "さっき無効にしたため：\(text)", en: "Because this was just removed: \(text)")
            : M.text("因为刚改了：\(text)", ja: "さっき直したため：\(text)", en: "Because this just changed: \(text)")
    }
    static var batchUnsureFoot: String {
        text("点这条可以改或删；不用改就不用管。", ja: "タップすると直したり消したりできます。直さなくていいならそのままで大丈夫です。", en: "Tap one to edit or delete it. If it's fine, leave it.")
    }
    static var batchHidden: String { text("这条不在这里显示", ja: "ここには表示しません", en: "Not shown here") }
    static var batchItemKept: String { text("之后又改过，没撤回", ja: "そのあと変わったので戻していません", en: "Changed later, not undone") }
    static var undoBatch: String { text("撤回这一批", ja: "このまとまりを取り消す", en: "Undo this batch") }
    static var undoBatchDetail: String {
        text("这一批改的、记下的、作废的都会恢复原样。", ja: "このまとまりで変えたもの・記憶したもの・無効にしたものを元に戻します。", en: "Everything this batch changed, added or removed goes back to how it was.")
    }
    static var confirmUndoBatch: String { text("撤回这一批记忆改动", ja: "このまとまりの記憶の変更を取り消す", en: "Undo this batch of memory changes") }
    static var batchUndone: String { text("这一批已经撤回了。", ja: "このまとまりは取り消し済みです。", en: "This batch was undone.") }
    static func batchKept(_ count: Int) -> String {
        text("有 \(count) 条之后又改过，没撤回", ja: "\(count) 件はそのあと変わったので戻していません", en: "\(count) changed later and \(count == 1 ? "was" : "were") not undone")
    }
    static var confirmEdit: String { text("改这条记忆", ja: "この記憶を直す", en: "Edit this memory") }

    static func basis(_ basis: MemoryBasis) -> String {
        switch basis {
        case .inferred: return text("从记录看出来的。", ja: "記録から読み取りました。", en: "Inferred from records.")
        case .imported(let source): return imported(source) + text("。", ja: "。", en: ".")
        case .savedBy(let agent): return savedBy(agent) + text("。", ja: "。", en: ".")
        case .written(let origin, let date, let quote): return written(origin, date.map(shortDate), quote)
        case .said(let date, let quote):
            let day = date.map(shortDate)
            switch (day, quote) {
            case let (day?, quote?):
                return text("\(day)你说“\(quote)”。", ja: "\(day)に「\(quote)」と言いました。", en: "On \(day) you said \"\(quote)\".")
            case let (nil, quote?):
                return text("你说“\(quote)”。", ja: "「\(quote)」と言いました。", en: "You said \"\(quote)\".")
            case let (day?, nil):
                return text("\(day)你说的。", ja: "\(day)にあなたが言いました。", en: "You said it on \(day).")
            case (nil, nil):
                return text("你说的。", ja: "あなたが言いました。", en: "You said it.")
            }
        }
    }

    private static func written(_ origin: MemoryOrigin, _ date: String?, _ quote: String?) -> String {
        let place = switch origin {
        case .file: text("你给的文件里", ja: "あなたが渡したファイル", en: "a file you gave me")
        case .mail: text("一封邮件里", ja: "メール", en: "an email")
        case .web: text("网页里", ja: "ウェブページ", en: "a web page")
        case .app: text("接入的应用里", ja: "連携アプリ", en: "a connected app")
        case .document: text("一份文件里", ja: "ファイル", en: "a document")
        case .perception: text("感知记录里", ja: "感知の記録", en: "what was sensed")
        default: text("外面来的内容里", ja: "外部の内容", en: "outside content")
        }
        guard origin != .unchecked, origin != .reminder else { return self.origin(origin) + text("。", ja: "。", en: ".") }
        let ending = quote.map { text("写的：“\($0)”。", ja: "に書かれていました：「\($0)」。", en: ": \"\($0)\".") }
            ?? text("写的。", ja: "に書かれていました。", en: ".")
        guard let date else { return text("\(place)\(ending)", ja: "\(place)\(ending)", en: "Written in \(place)\(ending)") }
        let joined = [.mail, .web, .document, .perception].contains(origin) ? "\(date)的\(place)" : "\(date)\(place)"
        return text("\(joined)\(ending)", ja: "\(date)の\(place)\(ending)", en: "On \(date), written in \(place)\(ending)")
    }

    static func origin(_ origin: MemoryOrigin) -> String {
        switch origin {
        case .owner: toldBy(nil)
        case .file: text("你给的文件", ja: "あなたが渡したファイル", en: "A file you gave me")
        case .imported: imported(nil)
        case .agent: savedBy(nil)
        case .reminder: text("建提醒时记的", ja: "リマインダー作成時に記録", en: "Noted when setting a reminder")
        case .inferred: inferred
        case .mail: text("来自邮件", ja: "メールから", en: "From email")
        case .web: text("来自网页", ja: "ウェブページから", en: "From a web page")
        case .app: text("来自接入的应用", ja: "連携アプリから", en: "From a connected app")
        case .document: text("来自文件", ja: "ファイルから", en: "From a document")
        case .perception: text("来自感知记录", ja: "感知の記録から", en: "From sensing records")
        case .outside: text("来自外部内容", ja: "外部の内容から", en: "From outside content")
        case .unchecked: text("来源还没核对", ja: "出どころは未確認", en: "Source not checked yet")
        }
    }

    static func provenance(_ provenance: MemoryProvenance) -> String {
        switch provenance {
        case .inferred: inferred
        case .imported(let source): imported(source)
        case .savedBy(let agent): savedBy(agent)
        case .toldBy(let date): toldBy(date.map(shortDate))
        case .written(let origin, let date):
            date.map { "\(self.origin(origin)) · \(shortDate($0))" } ?? self.origin(origin)
        }
    }

    static func savedBy(_ agent: String?) -> String {
        agent.map(savedByAgent) ?? text("别的助手存进来的", ja: "ほかのアシスタントが保存", en: "Saved by another assistant")
    }

    static func fileStored(_ count: Int) -> String {
        text("存了 \(count) 条", ja: "\(count) 件を保存", en: "\(count) \(count == 1 ? "memory" : "memories") saved")
    }

    static func fileTitle(_ batch: MemoryImport) -> String {
        batch.fileName ?? imported(batch.source)
    }

    static func fileHeader(_ batch: MemoryImport) -> String {
        let stored = fileStored(batch.itemCount)
        return Timestamp.parse(batch.createdAt).map { "\(shortDate($0)) · \(stored)" } ?? stored
    }

    static var undoFile: String { text("撤回这批", ja: "このまとまりを取り消す", en: "Undo this batch") }
    static var undoFileDetail: String {
        text("这份文件存下的记忆都会拿掉，文件还在“照片和文件”里。", ja: "このファイルから保存した記憶をすべて外します。ファイルは「写真とファイル」に残ります。", en: "Every memory saved from this file is removed. The file stays in Photos & Files.")
    }
    static var confirmUndoFile: String { text("撤回这份文件存下的记忆", ja: "このファイルから保存した記憶を取り消す", en: "Undo the memories saved from this file") }
    static var fileUndone: String { text("这份文件存的都撤回了", ja: "このファイルから保存したものはすべて取り消しました", en: "Everything saved from this file was undone") }

    static var recheckTitle: String { text("重新核对来源", ja: "出どころの再確認", en: "Sources rechecked") }
    static func recheckRow(_ recheck: MemorySourceRecheck) -> String {
        let day = Timestamp.parse(recheck.finishedAt).map(pairedDay) ?? ""
        let count = recheck.items.count
        return text("\(day) · 重新核对来源 · \(count) 条", ja: "\(day) · 出どころの再確認 · \(count) 件", en: "\(day) · Sources rechecked · \(count)")
    }
    static var recheckFoot: String {
        text("以前没核对清楚的，按这句话是谁说的重新核对了一遍。", ja: "以前確認しきれなかったものを、誰の言葉かで確認し直しました。", en: "Memories that weren't settled before were checked again by who said them.")
    }
    static var undoRecheckDetail: String {
        text("这些记忆的来源会变回核对以前的样子，内容不变。", ja: "出どころが再確認の前に戻ります。内容は変わりません。", en: "Their sources go back to how they were before. The text stays the same.")
    }

    static func lastUsed(_ date: Date?) -> String {
        guard let date else { return neverUsed }
        return shortDate(date)
    }

    static func toldBy(_ date: String?) -> String {
        guard let date else { return text("你说的", ja: "あなたが言った", en: "You said") }
        return text("你说的 · \(date)", ja: "あなたが言った · \(date)", en: "You said · \(date)")
    }

    static func imported(_ source: String?) -> String {
        guard let source else { return text("导入的", ja: "インポートした記憶", en: "Imported") }
        let name = switch source {
        case "codex": "Codex"
        case "assistant": text("别的助手", ja: "ほかのアシスタント", en: "Another assistant")
        default: "Himawari"
        }
        return text("\(name) 存进来的", ja: "\(name) が保存", en: "Saved by \(name)")
    }

    static func category(_ name: String) -> String {
        switch name {
        case "identity": text("关于你", ja: "あなたについて", en: "About you")
        case "preference": text("喜好", ja: "好み", en: "Preferences")
        case "relationship": text("人", ja: "人", en: "People")
        case "goal": text("目标", ja: "目標", en: "Goals")
        case "project", "project-line": text("工作", ja: "仕事", en: "Work")
        case "rule": text("规矩", ja: "決まりごと", en: "House rules")
        case "health": text("身体", ja: "からだ", en: "Health")
        case "finance": text("钱", ja: "お金", en: "Money")
        case "event": text("日子", ja: "予定", en: "Dates")
        default: text("其他", ja: "その他", en: "Other")
        }
    }

    static func shortDate(_ date: Date) -> String {
        SystemDate.day(date)
    }

    static func pairedDay(_ date: Date) -> String {
        SystemDate.day(date)
    }

    static var thisIPhone: String { text("这台 iPhone", ja: "この iPhone", en: "This iPhone") }

    static func relative(_ date: Date) -> String {
        date.formatted(.relative(presentation: .named).locale(locale))
    }

    static func presence(_ presence: DevicePresence) -> String {
        switch presence {
        case .connected: text("在线", ja: "オンライン", en: "Online")
        case .justNow: text("刚刚", ja: "たった今", en: "Just now")
        case .seen(let date):
            relative(date)
        case .neverSeen: text("还没连过", ja: "まだつながっていません", en: "Never connected")
        }
    }

    static var deviceName: String { text("名字", ja: "名前", en: "Name") }
    static var deviceNow: String { text("现在", ja: "いま", en: "Now") }
    static var signedInOn: String { text("登录于", ja: "サインイン日", en: "Signed In") }
    static var deviceVersion: String { text("版本", ja: "バージョン", en: "Version") }

    static func channel(_ value: String) -> String? {
        switch value {
        case "direct": text("自用直装", ja: "直接インストール", en: "Direct install")
        case "testflight": "TestFlight"
        case "app_store": "App Store"
        case "mac_direct": text("Mac 直装", ja: "Mac 直接インストール", en: "Mac direct install")
        default: nil
        }
    }

    static var removeDevice: String { text("移除这台设备", ja: "このデバイスを削除", en: "Remove This Device") }
    static func confirmRemove(_ name: String) -> String { text("移除 \(name)", ja: "\(name) を削除", en: "Remove \(name)") }
    static var renameTitle: String { text("给这台设备起个名字", ja: "このデバイスに名前をつける", en: "Name this device") }
    static var ok: String { text("好", ja: "OK", en: "OK") }
    static var lastConnected: String { text("上次连上", ja: "最後の接続", en: "Last connected") }
    static var cancel: String { text("取消", ja: "キャンセル", en: "Cancel") }

    private static var locale: Locale { .autoupdatingCurrent }

    static var notificationsTitle: String { text("通知", ja: "通知", en: "Notifications") }

    static func quoted(_ quote: String) -> String {
        text("“\(quote)”", ja: "「\(quote)」", en: "\u{201C}\(quote)\u{201D}")
    }

    static func dayAndTime(_ date: Date, now: Date, calendar: Calendar = .current) -> String {
        SystemDate.dayAndTime(date, now: now, calendar: calendar)
    }
    static var gmailTitle: String { "Gmail" }
    static var gmailConnectBody: String {
        text(
            "每 15 分钟看一次新邮件，要你处理的事和快到期的事由 Himawari 告诉你；只有要紧又快到期的才推送。你让它写信时，每封发出前都会先问你。",
            ja: "15 分ごとに新着メールを読み、対応が必要なことや期限が近いことを伝えます。急ぎで期限が近いものだけ通知します。メールの送信は、1 通ごとに先に確認します。",
            en: "Every 15 minutes Himawari reads new mail and tells you what needs you and what is due soon. Only urgent things due soon are pushed. When you ask it to write, it asks you before each email goes out."
        )
    }
    static var gmailNotConnected: String { text("没连接", ja: "未接続", en: "Not connected") }
    static var gmailConnect: String { text("连接 Gmail", ja: "Gmail を接続", en: "Connect Gmail") }
    static var gmailSendDetail: String {
        text(
            "让 Himawari 替你写信、回信，每封发出前都先问你。以前连接的需要授权一次发信权限。",
            ja: "Himawari にメールの作成と返信を任せます。送信前に 1 通ずつ確認します。以前に接続した場合は、送信の許可を一度与えてください。",
            en: "Lets Himawari write and reply for you, asking before each email goes out. If you connected earlier, allow sending once."
        )
    }
    static var gmailGrantSend: String { text("授权发邮件", ja: "送信を許可", en: "Allow sending") }
    static var gmailAccounts: String { text("邮箱账号", ja: "メールアカウント", en: "Mail accounts") }
    static var gmailDefaultAccount: String { text("默认发信账号", ja: "既定の送信アカウント", en: "Default for sending") }
    static var gmailAddAccount: String { text("添加邮箱账号", ja: "アカウントを追加", en: "Add an account") }
    static var gmailMakeDefault: String { text("设为默认发信账号", ja: "既定の送信アカウントにする", en: "Make default for sending") }
    static var gmailDisconnectAccount: String { text("断开这个账号", ja: "このアカウントの接続を解除", en: "Disconnect this account") }
    static var gmailAccountExpired: String { text("授权失效，需要重新连接", ja: "許可が切れています。再接続が必要です", en: "Access expired. Reconnect to keep using it") }
    static var gmailReconnect: String { text("重新连接", ja: "再接続", en: "Reconnect") }
    static func gmailConnectedOn(_ date: Date) -> String {
        text("连接于 \(pairedDay(date))", ja: "\(pairedDay(date))に接続", en: "Connected \(pairedDay(date))")
    }
    static var gmailLastRead: String { text("上次看邮件", ja: "最後にメールを確認", en: "Last checked mail") }
    static var gmailExpired: String { text("Google 授权失效，Gmail 读不了", ja: "Google の許可が切れ、Gmail を読めません", en: "Google access expired, so Gmail can’t be read") }
    static func gmailUnreadSince(_ date: Date) -> String {
        let shown = date.formatted(.dateTime.month().day().hour().minute().locale(locale))
        return text("从 \(shown) 起没看邮件", ja: "\(shown) 以降メールを確認していません", en: "No mail checked since \(shown)")
    }
    static var gmailDailyLimit: String { text("今天到了每日费用上限，0:00 恢复", ja: "今日の費用上限に達しました。0:00 に再開します", en: "Today’s cost limit is reached; checks resume at 0:00") }
    static var gmailWatch: String { text("盯着新邮件", ja: "新着メールを見張る", en: "Watch new mail") }
    static var gmailWatchOn: String { text("Himawari 定时看新邮件，要紧的会提醒你", ja: "Himawari が定期的に新着メールを確認し、大事なものを知らせます", en: "Himawari checks new mail on a schedule and tells you about what matters") }
    static var gmailWatchOff: String { text("Himawari 现在不自己看新邮件", ja: "Himawari は今、自分では新着メールを確認しません", en: "Himawari isn’t checking new mail on its own right now") }
    static var gmailWatchStart: String { text("开始盯着新邮件", ja: "新着メールの見張りを始める", en: "Start watching new mail") }
    static var gmailWatchStop: String { text("不再盯着新邮件", ja: "新着メールの見張りをやめる", en: "Stop watching new mail") }
    static var connectionConnected: String { text("已连接", ja: "接続済み", en: "Connected") }
    static var connectionState: String { text("状态", ja: "状態", en: "Status") }
    static var connectionAccount: String { text("账号", ja: "アカウント", en: "Account") }
    static var connectionSince: String { text("连接于", ja: "接続した日", en: "Connected on") }
    static var connectionExpired: String { text("授权失效，要重新连接", ja: "許可が切れました。再接続してください", en: "Access expired. Reconnect") }
    static func connectionConnect(_ title: String) -> String { text("连接 \(title)", ja: "\(title) を接続", en: "Connect \(title)") }
    static func connectionAbout(_ title: String) -> String {
        text(
            "连接后 Himawari 能用 \(title) 查东西；建、改、删之类会改东西的操作，每次都先问你。",
            ja: "接続すると Himawari が \(title) で調べものができます。作成・変更・削除など内容を変える操作は毎回先に確認します。",
            en: "Once connected, Himawari can look things up in \(title). Anything that creates, changes or deletes something asks you first, every time."
        )
    }
    static func connectionDisconnect(_ title: String) -> String { text("断开 \(title)", ja: "\(title) の接続を解除", en: "Disconnect \(title)") }
    static var connectionDisconnectDetail: String {
        text("Himawari 不再能用这个应用，存在服务器上的登录也一并删掉。", ja: "Himawari はこのアプリを使えなくなり、サーバーに保存したログインも削除します。", en: "Himawari can no longer use this app, and the sign-in kept on the server is deleted.")
    }
    static func connectionDenied(_ title: String) -> String { text("你没有同意，\(title) 没连上", ja: "許可されなかったため、\(title) に接続していません", en: "Access wasn’t granted, so \(title) isn’t connected") }
    static func connectionFailed(_ title: String) -> String { text("\(title) 没连上，再试一次", ja: "\(title) に接続できませんでした。もう一度お試しください", en: "\(title) didn’t connect. Try again") }
    static func connectionUnheard(_ title: String) -> String { text("还不知道 \(title) 接没接上", ja: "\(title) に接続できたかまだわかりません", en: "Not sure yet if \(title) is connected") }
    static func connectionProblemDetail(_ outcome: ConnectionOutcome, _ title: String) -> String? {
        switch outcome {
        case .expired:
            text("这次授权已经失效（超过 10 分钟没完成，或已经用过一次）。再点一次连接就行。", ja: "この許可は無効になりました（10 分以上かかったか、すでに使われています）。もう一度接続してください。", en: "This sign-in expired (it took over 10 minutes or was already used). Tap Connect again.")
        case .refused:
            text("\(title) 那边没有发出授权，可能是权限范围或应用设置有问题。再试一次；还不行就告诉 Himawari。", ja: "\(title) 側が許可を出しませんでした。権限の範囲やアプリの設定に問題がある可能性があります。", en: "\(title) didn’t issue access, possibly because of the requested permissions or the app’s settings. Try again, and tell Himawari if it keeps happening.")
        case .exchangeFailed:
            text("你已经同意了，但服务器向 \(title) 换取登录凭证时失败。再试一次；还不行就告诉 Himawari。", ja: "許可は済みましたが、サーバーが \(title) からログイン情報を受け取れませんでした。", en: "You approved it, but the server couldn’t get the sign-in from \(title). Try again, and tell Himawari if it keeps happening.")
        case .serverRejected:
            text("服务器没有接受这次连接请求。更新 App 后再试。", ja: "サーバーがこの接続リクエストを受け付けませんでした。App を更新してからもう一度お試しください。", en: "The server didn’t accept this request. Update the app and try again.")
        case .unheard:
            text("登录已经送出，但没收到 Himawari 服务器的回话。联网后回“数据和应用”看一眼，没接上再连一次。", ja: "ログインは送信しましたが、Himawari のサーバーから返事がありません。ネットワークにつないで「データとアプリ」を確認し、未接続ならもう一度接続してください。", en: "Your sign-in was sent, but the Himawari server’s answer never arrived. Once you’re online, check Data and Apps, and connect again if it isn’t there.")
        case .unreachable:
            text("现在连不上 Himawari 的服务器，联网后再试。", ja: "Himawari のサーバーにつながりません。ネットワークを確認してもう一度お試しください。", en: "Can’t reach the Himawari server right now. Try again once you’re online.")
        default:
            nil
        }
    }
    static var connectionAdd: String { text("添加应用", ja: "アプリを追加", en: "Add App") }
    static var connectionAddByUrl: String { text("填网址添加", ja: "URL で追加", en: "Add by URL") }
    static var connectionStepSetup: String { text("第 1 步：去对方那边建一个登录凭据", ja: "ステップ 1：相手側でログイン用の認証情報を作る", en: "Step 1: create sign-in credentials with the service") }
    static var connectionStepFill: String { text("第 2 步：把拿到的编号和密钥填进来", ja: "ステップ 2：もらった ID とシークレットを入れる", en: "Step 2: paste the ID and secret it gives you") }
    static var connectionCallback: String { text("回调地址（Redirect URI）", ja: "コールバック URL（Redirect URI）", en: "Redirect URI") }
    static var connectionOpenSetup: String { text("打开对方的设置页", ja: "相手の設定ページを開く", en: "Open the setup page") }
    static var connectionSetupNote: String {
        text(
            "对方要登记过的 App 才让登录，只用做这一次。建的时候把上面的地址填进 Redirect URI。",
            ja: "相手は登録済みのアプリだけにログインを許可します。作業は一度だけです。作るときに上のアドレスを Redirect URI に入れてください。",
            en: "The service only lets registered apps sign in. You do this once. Use the address above as the redirect URI."
        )
    }
    static var connectionAddAddress: String { text("网址", ja: "URL", en: "URL") }
    static var connectionAddName: String { text("名字", ja: "名前", en: "Name") }
    static var connectionAddNamePrompt: String { text("可不填", ja: "任意", en: "Optional") }
    static var connectionAddButton: String { text("添加", ja: "追加", en: "Add") }
    static var connectionAddAdvanced: String { text("高级", ja: "詳細", en: "Advanced") }
    static var connectionAddClientId: String { text("客户端编号（Client ID）", ja: "クライアント ID", en: "Client ID") }
    static var connectionAddClientSecret: String { text("客户端密钥（Client Secret）", ja: "クライアントシークレット（Client Secret）", en: "Client secret") }
    static var connectionAddAdvancedNote: String {
        text(
            "对方要求时才填。",
            ja: "相手に求められたときだけ入力します。",
            en: "Only if the service asks for them."
        )
    }
    static var connectionAddWarning: String {
        text(
            "只添加你信任的服务。Himawari 每次用它之前都会先问你。",
            ja: "信頼できるサービスだけを追加してください。Himawari は使う前に毎回確認します。",
            en: "Only add services you trust. Himawari asks before each use."
        )
    }
    static var connectionAddReason: String { text("添加应用", ja: "アプリを追加", en: "Add an app") }
    static var connectionAddInvalid: String {
        text("网址要以 https:// 开头，不能写账号密码，也不能是内网地址", ja: "URL は https:// で始まり、アカウント情報や社内ネットワークのアドレスを含めないでください", en: "The URL must start with https:// and can’t include a sign-in or a private network address")
    }
    static var connectionAddUnreachable: String { text("连不上这个网址，或者它不是 MCP 服务器", ja: "この URL に接続できないか、MCP サーバーではありません", en: "Couldn’t reach this URL, or it isn’t an MCP server") }
    static var connectionAddFailed: String { text("没加上，再试一次", ja: "追加できませんでした。もう一度お試しください", en: "Couldn’t add it. Try again") }
    static func connectionAddedAbout(_ title: String) -> String {
        text(
            "\(title) 是你自己添加的。连接后 Himawari 每次用它的工具之前都先问你，包括只是查东西的。",
            ja: "\(title) はあなたが追加したアプリです。接続後、Himawari はそのツールを使う前に、調べるだけのものも含めて毎回確認します。",
            en: "You added \(title) yourself. Once connected, Himawari asks you before using any of its tools, even ones that only look things up."
        )
    }
    static func connectionRemove(_ title: String) -> String { text("移除 \(title)", ja: "\(title) を削除", en: "Remove \(title)") }
    static var connectionRemoveDetail: String {
        text("这个应用从列表里去掉，存在服务器上的登录和客户端编号也一并删掉。", ja: "このアプリを一覧から外し、サーバーに保存したログインとクライアント ID も削除します。", en: "The app leaves the list, and the sign-in and client ID kept on the server are deleted.")
    }
    static func connectionClientRequired(_ title: String) -> String { text("\(title) 要你提供客户端编号", ja: "\(title) にはクライアント ID が必要です", en: "\(title) needs a client ID") }
    static func connectionClientRequiredDetail(_ title: String, _ redirectUri: String) -> String {
        text(
            "\(title) 不能自动给 Himawari 发编号。去它的开发者后台建一个应用，回调地址填 \(redirectUri)；然后移除这个应用，重新添加时在“高级”里填上编号。",
            ja: "\(title) は Himawari に ID を自動で発行できません。開発者向け設定でアプリを作り、コールバック URL に \(redirectUri) を入れてください。そのあとこのアプリを削除し、追加し直すときに「詳細」に ID を入れます。",
            en: "\(title) can’t issue Himawari an ID on its own. Create an app in its developer settings with the callback URL \(redirectUri), then remove this app and add it again with the ID under Advanced."
        )
    }
    static var chatApps: String { text("聊天软件", ja: "チャットアプリ", en: "Chat Apps") }
    static var chatAppsNote: String { text("在那边一对一找 Himawari。回答也发回那边。", ja: "そこで Himawari と一対一で話せます。返事もそこに届きます。", en: "Talk to Himawari one to one there. Answers go back there too.") }
    static var chatAppOnce: String { text("只做一次", ja: "最初の一回だけ", en: "Just once") }
    static var chatAppOpenAccount: String { text("开一个免费的官方账号", ja: "無料の公式アカウントを作る", en: "Create a free official account") }
    static func chatAppOpenAccountDetail(_ title: String) -> String {
        text("在 \(title) 的网站上，用你自己的 \(title) 登录", ja: "\(title) のサイトで、自分の \(title) でログインします", en: "On the \(title) website, signed in with your own \(title)")
    }
    static var chatAppPaste: String { text("贴在这里", ja: "ここに貼り付け", en: "Paste here") }
    static var chatAppPasted: String { text("已贴上", ja: "貼り付け済み", en: "Pasted") }
    static var chatAppKeysNote: String { text("这两样直接进密钥库，不进聊天，Himawari 看不到。", ja: "この 2 つは鍵の保管庫に直接入り、チャットには残らず、Himawari にも見えません。", en: "Both go straight into the key vault, never into the chat, and Himawari can’t see them.") }
    static func chatAppOpen(_ title: String) -> String { text("打开 \(title)", ja: "\(title) を開く", en: "Open \(title)") }
    static func chatAppRefused(_ title: String) -> String { text("\(title) 不认这两样，核对后重新贴一次", ja: "\(title) がこの 2 つを受け付けませんでした。確認して貼り直してください", en: "\(title) didn’t accept these. Check them and paste again") }
    static func chatAppUnreachable(_ title: String) -> String { text("现在连不上 \(title)，稍后再试", ja: "いま \(title) につながりません。あとでもう一度お試しください", en: "Can’t reach \(title) right now. Try again later") }
    static func chatAppNotReceiving(_ title: String) -> String { text("\(title) 还没把消息转过来。在 \(title) 的网站上打开“Use webhook”。", ja: "\(title) からまだメッセージが届きません。\(title) のサイトで「Webhook の利用」をオンにしてください。", en: "\(title) isn’t passing messages on yet. Turn on “Use webhook” on the \(title) website.") }
    static var chatAppStatus: String { text("状态", ja: "状態", en: "Status") }
    static var chatAppMessagesLeft: String { text("这个月还能主动发", ja: "今月あと送れる数", en: "Left to send this month") }
    static func chatAppMessages(_ count: Int) -> String { text("\(count) 条", ja: "\(count) 通", en: count == 1 ? "1 message" : "\(count) messages") }
    static func chatAppMessagesNote(_ title: String) -> String { text("条数当场从 \(title) 读。回复你不占条数，用完改成 App 通知，不会扣钱。", ja: "数は \(title) からその場で読みます。返信は数に入りません。使い切ったら App の通知に切り替わり、料金はかかりません。", en: "Read live from \(title). Replies don’t count. When they run out, you get App notifications instead, at no charge.") }
    static var chatAppOpenChat: String { text("打开对话", ja: "トークを開く", en: "Open chat") }
    static var chatAppDisconnect: String { text("断开", ja: "接続を解除", en: "Disconnect") }
    static var chatAppDisconnectNote: String { text("断开就停止收发，已经在主对话里的话还在。", ja: "解除すると送受信が止まります。メインの会話にある内容は残ります。", en: "Disconnecting stops messages both ways. What is already in the main conversation stays.") }
    static var chatAppDisconnectFailed: String { text("没断开，再试一次", ja: "解除できませんでした。もう一度お試しください", en: "Couldn’t disconnect. Try again") }
    static var gmailDisconnect: String { text("断开 Gmail", ja: "Gmail の接続を解除", en: "Disconnect Gmail") }
    static var gmailDisconnectDetail: String {
        text("Himawari 不再看你的邮件，Google 那边的授权也一并收回。", ja: "メールを読まなくなり、Google 側の許可も取り消します。", en: "Himawari stops reading your mail and the Google access is revoked.")
    }
    static var gmailDenied: String { text("你在 Google 没有同意，Gmail 没连上", ja: "Google で許可されなかったため、接続していません", en: "Google access wasn’t granted, so Gmail isn’t connected") }
    static var gmailFailed: String { text("Gmail 没连上，再试一次", ja: "Gmail に接続できませんでした。もう一度お試しください", en: "Gmail didn’t connect. Try again") }
}
