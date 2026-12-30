import Foundation

extension M {
    static var deleteAccount: String { text("删除账号", ja: "アカウントを削除", en: "Delete Account") }
    static var deleteAccountWhat: String {
        text(
            "聊天、记忆、文件、技能、做过的事、密码，还有 Himawari 的电脑，全部删掉。连着的应用会断开。",
            ja: "チャット、記憶、ファイル、スキル、やったこと、パスワード、Himawari のコンピューターをすべて削除します。つないだアプリとの接続も切れます。",
            en: "Deletes your chats, memories, files, skills, things done, passwords, and Himawari's computer. Connected apps are disconnected."
        )
    }
    static func deleteAccountWhen(_ eraseAt: Date) -> String {
        let day = SystemDate.day(eraseAt)
        return text(
            "\(day)彻底删完。在那之前用通行密钥登录，一切照旧。备份也在那天一起删。",
            ja: "\(day)に完全に消えます。それまでにパスキーでサインインすれば元どおりです。バックアップも同じ日に消えます。",
            en: "Everything is gone for good on \(day). Sign in with your passkey before then and nothing changes. Backups are erased that day too."
        )
    }
    static var exportFirst: String { text("先导出一份", ja: "先にエクスポートする", en: "Export a Copy First") }
    static var deleteAccountLimits: String {
        text(
            "已经发出去的邮件、建好的日程不会撤回。模型服务方自己的日志，我们删不了。",
            ja: "送信済みのメールや作成済みの予定は取り消されません。モデル提供元のログは、こちらからは消せません。",
            en: "Emails already sent and events already created stay. Logs kept by the model providers can't be deleted from here."
        )
    }
    static var deleteAccountUnreachable: String { text("读不到删除日期", ja: "削除日を読み込めません", en: "Can't load the deletion date") }
}
