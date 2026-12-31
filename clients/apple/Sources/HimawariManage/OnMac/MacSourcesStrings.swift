import HimawariCore

extension M {
    static var onYourMac: String { text("你的 Mac 上的", ja: "あなたの Mac", en: "On Your Mac") }
    static var onYourMacNote: String { text("这两样在 Mac 上开和关。", ja: "この 2 つは Mac でオン・オフします。", en: "Turn these on and off on your Mac.") }
    static var macMessagesTitle: String { text("信息", ja: "メッセージ", en: "Messages") }
    static var macMessagesKinds: String { text("短信和 iMessage", ja: "SMS と iMessage", en: "SMS and iMessage") }
    static var macMessagesSwitch: String { text("在 Mac 上打开 Himawari 的“设置 › 这台 Mac”来开关。", ja: "Mac の Himawari の「設定 › この Mac」でオン・オフします。", en: "Turn it on or off in Himawari on your Mac: Settings › This Mac.") }
    static var macMessagesAllow: String {
        text(
            "还差一步：在 Mac 的“系统设置 › 隐私与安全性 › 完全磁盘访问权限”里打开 Himawari。",
            ja: "あと一歩：Mac の「システム設定 › プライバシーとセキュリティ › フルディスクアクセス」で Himawari をオンにしてください。",
            en: "One more step: on your Mac, turn on Himawari in System Settings › Privacy & Security › Full Disk Access.")
    }
    static var yourMac: String { text("你的 Mac", ja: "あなたの Mac", en: "Your Mac") }
    static func macMessagesAccess(_ messages: MacSources.Messages) -> String {
        messages == .on ? accessReads : macMessagesState(messages)
    }
    static func macMessagesState(_ messages: MacSources.Messages) -> String {
        switch messages {
        case .on: text("开着", ja: "オン", en: "On")
        case .off: text("关着", ja: "オフ", en: "Off")
        case .notAllowed: text("还差一步", ja: "あと一歩", en: "One step left")
        }
    }
    static func macKeptDays(_ days: Int) -> String { text("最近 \(days) 天的备份", ja: "直近 \(days) 日分の控え", en: "Copy of the last \(days) days") }
    static var macKeptUse: String { text("Mac 睡着时用", ja: "Mac がスリープ中に使用", en: "Used while your Mac sleeps") }
    static var macKept: String { text("有", ja: "あり", en: "Kept") }
    static var macNotKept: String { text("没有", ja: "なし", en: "None") }
    static var macDeleteKept: String { text("删掉备份", ja: "控えを削除", en: "Delete the Copy") }
    static var macDeleteKeptNote: String { text("Mac 里的信息不动。", ja: "Mac のメッセージはそのままです。", en: "The messages on your Mac are untouched.") }
    static var macDeleteKeptReason: String { text("删掉服务器上的信息备份", ja: "サーバー上のメッセージの控えを削除", en: "Delete the server's copy of your messages") }
    static var macFoldersRow: String { text("文件夹", ja: "フォルダ", en: "Folders") }
    static var macFoldersTitle: String { text("Mac 上的文件夹", ja: "Mac のフォルダ", en: "Folders on Your Mac") }
    static func macFolderCount(_ count: Int) -> String { text("\(count) 个", ja: "\(count) 件", en: "\(count)") }
    static var macFoldersNone: String { text("没有", ja: "なし", en: "None") }
    static var macFoldersEmpty: String { text("还没有", ja: "まだありません", en: "None yet") }
    static var macFoldersNote: String { text("在 Mac 上打开 Himawari 的“设置 › 这台 Mac”来加和删。", ja: "Mac の Himawari の「設定 › この Mac」で追加・削除します。", en: "Add or remove them in Himawari on your Mac: Settings › This Mac.") }
    static func macSourcesProblem(_ problem: MacSourcesStore.Problem) -> String {
        switch problem {
        case .unread: text("现在读不到 Mac 上的状态，下拉再试一次", ja: "Mac の状態を読み込めませんでした。引っ張ってもう一度", en: "Couldn't read what's on your Mac. Pull to try again")
        case .notDeleted: text("没删成，再试一次", ja: "削除できませんでした。もう一度", en: "Couldn't delete it. Try again")
        }
    }
}
