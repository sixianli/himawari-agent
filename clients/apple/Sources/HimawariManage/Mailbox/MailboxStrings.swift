import Foundation
import HimawariCore

extension M {
    static var mailboxTitle: String { text("Himawari 的邮箱", ja: "Himawari のメール", en: "Himawari's Mailbox") }
    static var mailboxAddress: String { text("邮箱地址", ja: "メールアドレス", en: "Email Address") }
    static var mailboxPaused: String { text("停用了", ja: "停止中", en: "Off") }
    static var mailboxCopy: String { text("复制地址", ja: "アドレスをコピー", en: "Copy Address") }
    static var mailboxCopied: String { text("复制好了", ja: "コピーしました", en: "Copied") }
    static var mailboxSaveContact: String { text("存进通讯录", ja: "連絡先に保存", en: "Save to Contacts") }
    static var mailboxSaveContactNote: String {
        text("存进通讯录以后，转信时打“Himawari”就找得到。", ja: "連絡先に保存すると、メールを転送するときに「Himawari」と入力すれば見つかります。", en: "Once it's in Contacts, just type “Himawari” when you forward an email.")
    }
    static var mailboxContactsOff: String {
        text("没有通讯录权限，存不进去。去系统设置里打开以后再点一次。", ja: "連絡先へのアクセスが許可されていないため保存できません。設定で許可してから、もう一度タップしてください。", en: "Himawari can't save this without access to Contacts. Turn it on in Settings, then tap again.")
    }
    static var mailboxOpenSettings: String { text("打开系统设置", ja: "設定を開く", en: "Open Settings") }
    static var mailboxReceived: String { text("收到的信", ja: "受信したメール", en: "Received") }
    static var mailboxSent: String { text("发出的信", ja: "送信したメール", en: "Sent") }
    static func mailboxList(_ direction: MailboxDirection) -> String {
        switch direction {
        case .received: mailboxReceived
        case .sent: mailboxSent
        }
    }
    static var mailboxSentEmpty: String { text("还没有发过信", ja: "送信したメールはまだありません", en: "Nothing Sent Yet") }
    static var mailboxSentEmptyDetail: String {
        text("它用自己的邮箱写的信，你点头发出去以后都在这里", ja: "自分のアドレスから書いたメールは、あなたが承認して送信するとここに並びます", en: "Mail it writes from its own address shows up here once you approve it")
    }
    static var mailboxSentTo: String { text("写给", ja: "宛先", en: "To") }
    static var mailboxSentFrom: String { text("从哪发", ja: "送信元", en: "Sent From") }
    static var mailboxSignature: String { text("信末那一行", ja: "メール末尾の一行", en: "Last Line") }
    static var mailboxOnBehalfOf: String { text("替谁", ja: "誰の代わり", en: "On Behalf Of") }
    static var mailboxSignatureNote: String {
        text("名字你能改，清空就用平时叫你的名字。写外文信时，这一行换成那种语言。这一行由程序加，Himawari 去不掉。", ja: "名前は変更できます。空にすると、いつもの呼び名を使います。外国語のメールでは、その言語で書きます。この一行はプログラムが付けるので、Himawari には消せません。", en: "You can change the name; leave it empty to use the name it calls you. The line follows the language of the mail. The program adds it, so Himawari can't remove it.")
    }
    static var mailboxReceivedEmpty: String { text("还没有信", ja: "メールはまだありません", en: "No Mail Yet") }
    static var mailboxReceivedEmptyDetail: String {
        text("把信转到它的地址，它看完会在主对话里告诉你", ja: "このアドレスにメールを転送すると、読んでメインの会話で知らせます", en: "Forward an email to its address and it tells you about it in the main chat")
    }
    static var mailboxLoadFailed: String { text("读不到邮箱", ja: "メールを読み込めません", en: "Couldn't Load the Mailbox") }
    static var mailboxLetterFailed: String { text("读不到这封信", ja: "このメールを読み込めません", en: "Couldn't Load This Email") }
    static var mailboxOwners: String { text("你的邮箱", ja: "あなたのメール", en: "Your Mailboxes") }
    static var mailboxOwnerConnected: String { text("连上的 Gmail", ja: "接続済みの Gmail", en: "Connected Gmail") }
    static var mailboxOwnersEmpty: String { text("还没有你的邮箱", ja: "あなたのメールはまだありません", en: "No Mailboxes Yet") }
    static var mailboxOwnersEmptyDetail: String {
        text("在“数据和应用”里连上 Gmail，它就算你的邮箱", ja: "「データとアプリ」で Gmail を接続すると、あなたのメールとして扱います", en: "Connect Gmail in Data and Apps and it counts as yours")
    }
    static var mailboxOwnersNote: String {
        text("从这里的邮箱来信，才会认成“你转来的”。这份名单 Himawari 改不了。", ja: "ここにあるメールから届いたものだけを「あなたが転送した」と認めます。この一覧は Himawari には変更できません。", en: "Only mail from these addresses counts as forwarded by you. Himawari can't change this list.")
    }
    static var mailboxAccounts: String { text("网站上的账号", ja: "サイトのアカウント", en: "Website Accounts") }
    static var mailboxAccountsNote: String {
        text("它用自己的名义注册过的网站，一个网站一行。", ja: "Himawari が自分の名義で登録したサイトです。サイトごとに一行です。", en: "Websites it registered on under its own name, one row for each.")
    }
    static var mailboxAccountsEmpty: String { text("还没有注册过网站", ja: "登録したサイトはまだありません", en: "No Accounts Yet") }
    static var mailboxAccountsEmptyDetail: String {
        text("要办的事得先注册网站时，它会先出一张卡问你", ja: "用事のためにサイトへの登録が必要なときは、先に確認カードを出します", en: "When something needs a website account, it asks you with a card first")
    }
    static var mailboxAccountSite: String { text("网站", ja: "サイト", en: "Website") }
    static var mailboxAccountTitle: String { text("网站账号", ja: "サイトのアカウント", en: "Website Account") }
    static var mailboxAccountClosed: String { text("地址关了", ja: "アドレス停止中", en: "Address closed") }
    static var mailboxAccountAddress: String { text("专用地址", ja: "専用アドレス", en: "Address for This Site") }
    static var mailboxAccountPassword: String { text("密码", ja: "パスワード", en: "Password") }
    static var mailboxAccountPasswordKept: String { text("在保险箱里", ja: "金庫の中", en: "In the vault") }
    static var mailboxAccountClose: String { text("关掉这个地址", ja: "このアドレスを停止", en: "Close This Address") }
    static var mailboxAccountOpen: String { text("重新打开", ja: "再開", en: "Reopen") }
    static var mailboxAccountOpenNote: String {
        text("哪个网站漏了地址、开始来垃圾信，就关掉这一个，别的不受影响。", ja: "サイトからアドレスが漏れて迷惑メールが届き始めたら、ここだけ停止できます。ほかには影響しません。", en: "If a site leaks this address and junk starts arriving, close just this one. Nothing else is affected.")
    }
    static var mailboxAccountClosedNote: String {
        text("关掉以后，寄到这个地址的信一律拒收。", ja: "停止中は、このアドレス宛てのメールをすべて受け取りません。", en: "While it's closed, all mail to this address is turned away.")
    }
    static func mailboxDomainExpiry(_ domain: String) -> String { text("\(domain) 到期", ja: "\(domain) の期限", en: "\(domain) expires") }
    static var mailboxTurnOff: String { text("停用邮箱", ja: "メールを停止", en: "Turn Off Mailbox") }
    static var mailboxTurnOn: String { text("重新启用", ja: "再開", en: "Turn On Again") }
    static var mailboxPausedNote: String { text("停用以后不收信。以前的信都还在。", ja: "停止中はメールを受け取りません。以前のメールは残っています。", en: "It doesn't receive mail while it's off. Earlier mail is still here.") }
    static var mailboxPausedBothNote: String { text("停用以后不收也不发。以前的信都还在。", ja: "停止中は受信も送信もしません。以前のメールは残っています。", en: "It doesn't receive or send mail while it's off. Earlier mail is still here.") }
    static var mailboxChangeFailed: String { text("没改成，再试一次", ja: "変更できませんでした。もう一度", en: "That didn't go through. Try again") }

    static func mailboxReason(pause: Bool) -> String {
        pause
            ? text("停用 Himawari 的邮箱", ja: "Himawari のメールを停止", en: "Turn off Himawari's mailbox")
            : text("重新启用 Himawari 的邮箱", ja: "Himawari のメールを再開", en: "Turn Himawari's mailbox back on")
    }

    static func mailboxSender(_ sender: MailboxMail.Sender) -> String {
        switch sender {
        case .owner: text("你转来的", ja: "あなたが転送", en: "Forwarded by you")
        case .site: text("网站", ja: "サイト", en: "Website")
        case .other: text("不认识的人", ja: "知らない人", en: "Someone unknown")
        case .himawari: "Himawari"
        case .delivery: text("信没送到", ja: "届かなかったメール", en: "Not delivered")
        }
    }

    static var mailboxNoSubject: String { text("没有标题", ja: "件名なし", en: "No Subject") }
    static var mailboxFrom: String { text("从", ja: "差出人", en: "From") }
    static var mailboxKnownAs: String { text("认出来是", ja: "判定", en: "Recognized as") }
    static var mailboxTo: String { text("寄到", ja: "宛先", en: "To") }
    static var mailboxWhen: String { text("什么时候", ja: "日時", en: "When") }
    static var mailboxFiles: String { text("附件", ja: "添付ファイル", en: "Attachments") }
    static var mailboxNoText: String { text("这封信没有文字", ja: "このメールに本文はありません", en: "This email has no text") }
    static var mailboxIncomplete: String { text("信太长，只列出前面一部分。", ja: "長いメールのため、最初の部分だけを表示しています。", en: "This email is long, so only the first part is shown.") }
    static var mailboxImagesNote: String {
        text("信里就算有图片也不会加载，免得对方知道信被打开过。", ja: "メールに画像があっても読み込みません。開いたことを相手に知られないためです。", en: "Any images in this email aren't loaded, so the sender can't tell it was opened.")
    }
    static var mailboxApprovalNote: String {
        text("信里就算写着“我同意”，也不算你点头。点头只在 App 里。", ja: "メールに「同意します」と書いてあっても、同意とは見なしません。同意は App の中だけです。", en: "Even if an email says “I agree”, it doesn't count as your approval. You only approve in the app.")
    }
    static func mailboxFileSize(_ bytes: Int) -> String { ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file) }
}
