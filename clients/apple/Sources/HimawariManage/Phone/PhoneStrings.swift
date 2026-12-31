import Foundation
import HimawariCore

extension M {
    static var phoneTitle: String { text("Himawari 的电话", ja: "Himawari の電話", en: "Himawari's Phone") }
    static var phoneOff: String { text("停用了", ja: "停止中", en: "Off") }
    static var phoneNumber: String { text("号码", ja: "番号", en: "Number") }
    static var phoneCalls: String { text("每通电话", ja: "通話の記録", en: "Every Call") }
    static var phoneCallsEmpty: String { text("还没有电话", ja: "まだ通話はありません", en: "No Calls Yet") }
    static var phoneCallsEmptyDetail: String {
        text("打出去的和打进来的都会在这里", ja: "かけた電話も受けた電話もここに出ます", en: "Calls it makes and receives will be listed here")
    }
    static var phoneShopsRefusingAi: String { text("不接 AI 电话的店", ja: "AI の電話を受けない店", en: "Places That Don't Take AI Calls") }
    static var phoneShopsEmpty: String { text("还没有", ja: "まだありません", en: "None Yet") }
    static var phoneShopsNote: String {
        text("Himawari 不会再替你打给这些店。", ja: "Himawari はこれらの店にはもうかけません。", en: "Himawari won't call these places for you again.")
    }
    static func phoneRefusedOn(_ day: String) -> String { text("\(day)说不接", ja: "\(day)に断られました", en: "Said no \(day)") }
    static var phoneAllowAgain: String { text("可以再打", ja: "またかけてよい", en: "Allow Calls Again") }
    static var phoneSpent: String { text("本月话费", ja: "今月の通話料", en: "Spent This Month") }
    static var phoneMost: String { text("每月最多", ja: "月の上限", en: "Monthly Limit") }
    static var phoneMostChange: String { text("改每月上限", ja: "月の上限を変更", en: "Change Monthly Limit") }
    static var phoneCopyNumber: String { text("复制号码", ja: "番号をコピー", en: "Copy Number") }
    static var phoneMostNote: String {
        text("打之前算好会超，就先问你。", ja: "かける前に計算して、超えそうなら先に聞きます。", en: "It works out the cost before calling and asks you first if it would go over.")
    }
    static func phoneMostRange(_ most: Int) -> String {
        let amount = most.formatted()
        return text("只能填 0 到 \(amount) 的整数。", ja: "0 から \(amount) までの整数で入力してください。", en: "Enter a whole number from 0 to \(amount).")
    }
    static var phoneTurnOff: String { text("停用电话", ja: "電話を停止", en: "Turn Off Phone") }
    static var phoneTurnOn: String { text("重新启用", ja: "再開", en: "Turn On Again") }
    static var phonePausedNote: String {
        text("停用以后不打也不接，以前的通话文字还在。", ja: "停止中はかけも受けもしません。以前の通話の文字は残っています。", en: "It doesn't make or take calls while it's off. Earlier transcripts are still here.")
    }
    static var phoneLoadFailed: String { text("读不到电话", ja: "電話を読み込めません", en: "Couldn't Load the Phone") }
    static var phoneCallLoadFailed: String { text("读不到这通电话", ja: "この通話を読み込めません", en: "Couldn't Load This Call") }
    static var phoneChangeFailed: String { text("没改成，再试一次", ja: "変更できませんでした。もう一度", en: "That didn't go through. Try again") }
    static func phoneOnAir(_ shop: String) -> String { text("正在和 \(shop) 通话", ja: "\(shop) と通話中", en: "On the phone with \(shop)") }

    static func phoneYen(_ yen: Int) -> String {
        let amount = yen.formatted()
        return text("\(amount) 日元", ja: "\(amount) 円", en: "¥\(amount)")
    }

    static var phoneYenUnit: String { text("日元", ja: "円", en: "yen") }

    static func phoneReason(pause: Bool) -> String {
        pause
            ? text("停用 Himawari 的电话", ja: "Himawari の電話を停止", en: "Turn off Himawari's phone")
            : text("重新启用 Himawari 的电话", ja: "Himawari の電話を再開", en: "Turn Himawari's phone back on")
    }

    static var phoneHangUpReason: String { text("挂断这通电话", ja: "この通話を切る", en: "Hang up this call") }

    static func phoneAnswerReason(yes: Bool) -> String {
        yes
            ? text("答应店家说的", ja: "お店の提案を受ける", en: "Accept what they offered")
            : text("不要店家说的", ja: "お店の提案を断る", en: "Turn down what they offered")
    }

    static func phoneLimitReason(_ yen: Int) -> String {
        text("把每月话费上限改成 \(phoneYen(yen))", ja: "月の通話料の上限を \(phoneYen(yen)) に変更", en: "Change the monthly phone limit to \(phoneYen(yen))")
    }

    static func phoneAllowReason(_ shop: String) -> String {
        text("让 Himawari 可以再打给 \(shop)", ja: "Himawari が \(shop) にまたかけられるようにする", en: "Let Himawari call \(shop) again")
    }

    static func phoneDirection(_ direction: PhoneCall.Direction) -> String {
        switch direction {
        case .placed: text("打出", ja: "発信", en: "Outgoing")
        case .received: text("来电", ja: "着信", en: "Incoming")
        }
    }

    static func phoneOutcome(_ call: PhoneCall) -> String {
        switch call.state {
        case .waiting: text("还没打", ja: "まだかけていません", en: "Not called yet")
        case .calling where call.direction == .received: text("正在接", ja: "応答中", en: "Answering")
        case .calling: text("正在打", ja: "通話中", en: "Calling")
        case .over: call.result.map(phoneResult) ?? phoneResult(.unknown)
        }
    }

    static func phoneResult(_ result: PhoneCallResult) -> String {
        switch result {
        case .booked: text("订好了", ja: "予約できました", en: "Booked")
        case .unconfirmed: text("店家没说订好", ja: "店の確認が取れていません", en: "Not confirmed")
        case .askOwner: text("要先问你", ja: "あなたに確認が必要", en: "Needs your answer")
        case .takesNoAi: text("不接 AI 电话", ja: "AI の電話は不可", en: "Doesn't take AI calls")
        case .nothingAgreed: text("没订上", ja: "予約できませんでした", en: "Not booked")
        case .ownerTookOver: text("你接过去说的", ja: "あなたが話しました", en: "You took over")
        case .hungUp: text("挂断了", ja: "切れました", en: "Hung up")
        case .busy: text("占线", ja: "話し中", en: "Busy")
        case .noAnswer: text("没人接", ja: "応答なし", en: "No answer")
        case .refused: text("打不通", ja: "つながりません", en: "Couldn't connect")
        case .failed: text("电话出错了", ja: "通話でエラー", en: "Call failed")
        case .notReady: text("没准备好，没拨", ja: "準備できず発信せず", en: "Not ready, not called")
        case .voiceUsedUp: text("语音额度用完，没拨", ja: "音声の無料枠切れで発信せず", en: "Voice credit used up, not called")
        case .calledOff: text("取消了", ja: "取り消しました", en: "Cancelled")
        case .interrupted: text("中途断了", ja: "途中で切れました", en: "Cut off")
        case .phoneOff: text("电话停用着，没拨", ja: "電話が停止中で発信せず", en: "Phone was off, not called")
        case .tooLate: text("过了时间，没拨", ja: "時間切れで発信せず", en: "Too late, not called")
        case .leftMessage: text("留了话", ja: "伝言あり", en: "Left a message")
        case .noMessage: text("没留话", ja: "伝言なし", en: "No message")
        case .notWritten: text("留了话，没能写成文字", ja: "伝言あり、文字にできませんでした", en: "Left a message that couldn't be written down")
        case .unknown: text("打完了", ja: "終了", en: "Over")
        }
    }

    static func phoneCardChangeReason(_ shop: String) -> String {
        text("改打给 \(shop) 的这张卡", ja: "\(shop) への電話の内容を変更", en: "Change the card for calling \(shop)")
    }

    static var phoneCardPurpose: String { text("办什么", ja: "用件", en: "What For") }
    static var phoneCardAgree: String { text("可以答应", ja: "決めてよい範囲", en: "May Agree To") }
    static var phoneCardAsksOnly: String { text("什么都不答应，只问", ja: "何も決めず、聞くだけ", en: "Nothing, it only asks") }
    static var phoneCardTells: String { text("会说出", ja: "伝えること", en: "Will Say") }
    static var phoneCardOpening: String { text("第一句", ja: "最初のひと言", en: "First Words") }
    static var phoneCardShowJapanese: String { text("看日文", ja: "日本語で見る", en: "Show Japanese") }
    static var phoneCardShowMeaning: String { text("看中文", ja: "意味を見る", en: "Show Meaning") }
    static var phoneCardWhen: String { text("几点打", ja: "かける時間", en: "When") }
    static var phoneCardNow: String { text("现在", ja: "いますぐ", en: "Now") }
    static var phoneCardCallNow: String { text("点头就打", ja: "承認したらすぐかける", en: "Call as Soon as I Agree") }
    static var phoneCardChange: String { text("改时间和别的", ja: "時間などを変更", en: "Change Times and More") }
    static var phoneCardChangeTitle: String { text("改这张卡", ja: "内容を変更", en: "Change This Card") }
    static var phoneCardOverMonth: String {
        text("这一通打满会超过这个月的上限，你同意才打", ja: "最長まで話すと今月の上限を超えます。承認した場合だけかけます", en: "If this call runs to its longest it goes over this month's limit. It only calls if you agree")
    }
    static var phoneCardEarliest: String { text("最早", ja: "いちばん早くて", en: "Earliest") }
    static var phoneCardLatest: String { text("最晚", ja: "いちばん遅くて", en: "Latest") }
    static var phoneCardDropDay: String { text("这一天不行", ja: "この日は外す", en: "Not This Day") }
    static var phoneCardMostYen: String { text("每人最多", ja: "ひとり最高", en: "Most per Person") }
    static var phoneCardAsksPrice: String { text("没填就先问你", ja: "空欄なら先に確認", en: "Empty means it asks you") }
    static var phoneCardOther: String {
        text(
            "人数、办什么、第一句要改，就点“不打”，在聊天里告诉它，它会重新写一张。",
            ja: "人数・用件・最初のひと言を変えたいときは「かけない」を押して、チャットで伝えてください。書き直します。",
            en: "To change the number of people, what it's for or the first words, tap Don't Call and tell it in the chat. It writes a new card."
        )
    }

    static func phoneCardChecked(_ site: String) -> String {
        text("在 \(site) 上核对过", ja: "\(site) で確認済み", en: "Checked on \(site)")
    }

    static func phoneCardWindow(_ day: String, _ window: PhoneCard.Window) -> String {
        window.earliest == window.latest
            ? "\(day) \(window.earliest)"
            : text("\(day) \(window.earliest) 到 \(window.latest)", ja: "\(day) \(window.earliest)〜\(window.latest)", en: "\(day) \(window.earliest)–\(window.latest)")
    }

    static func phoneCardPeople(_ fewest: Int, _ most: Int) -> String {
        fewest == most
            ? text("\(most) 位", ja: "\(most) 名", en: most == 1 ? "1 person" : "\(most) people")
            : text("\(fewest) 到 \(most) 位", ja: "\(fewest)〜\(most) 名", en: "\(fewest)–\(most) people")
    }

    static func phoneCardPrice(_ yen: Int?) -> String {
        guard let yen else { return text("店家提到价钱先问你", ja: "金額の話が出たら先に確認", en: "Asks you first if a price comes up") }
        return text("每人最多 \(phoneYen(yen))", ja: "ひとり最高 \(phoneYen(yen))", en: "Up to \(phoneYen(yen)) per person")
    }

    static func phoneCardName(_ name: String, _ booking: String) -> String {
        text("名字“\(name)”（\(booking)）", ja: "名前「\(booking)」", en: "The name \(name) (\(booking))")
    }

    static func phoneCardCallback(_ number: String) -> String {
        text("回拨号码 \(number)", ja: "折り返し先 \(number)", en: "Callback number \(number)")
    }

    static func phoneCardTries(_ tries: Int, every minutes: Int) -> String {
        tries == 1
            ? text("没人接就不再打", ja: "出なければかけ直さない", en: "Doesn't try again if nobody answers")
            : text("没人接，隔 \(minutes) 分钟再打，一共最多 \(tries) 次", ja: "出なければ \(minutes) 分おきに、合わせて \(tries) 回まで", en: "Tries every \(minutes) minutes if nobody answers, \(tries) times at most")
    }

    static func phoneCardMostTries(_ tries: Int) -> String {
        text("没人接，一共最多打 \(tries) 次", ja: "出なければ合わせて \(tries) 回まで", en: tries == 1 ? "Calls once" : "Calls \(tries) times at most")
    }

    static func phoneCardCost(_ most: Int, month: Int, limit: Int) -> String {
        text(
            "最多 \(phoneYen(most))；这个月已算进 \(phoneYen(month))，上限 \(phoneYen(limit))",
            ja: "最大 \(phoneYen(most))。今月は \(phoneYen(month)) 計上済み、上限 \(phoneYen(limit))",
            en: "Up to \(phoneYen(most)). \(phoneYen(month)) counted this month, limit \(phoneYen(limit))"
        )
    }

    static func phoneWho(_ call: PhoneCall) -> String {
        call.shop ?? call.number ?? text("没显示号码", ja: "番号非通知", en: "No caller ID")
    }

    static var phoneMessage: String { text("来电文字", ja: "着信の文字", en: "Message") }
    static var phoneTranscript: String { text("通话文字", ja: "通話の文字", en: "Transcript") }
    static var phoneCalled: String { text("打给", ja: "かけた先", en: "Called") }
    static var phoneCalledBy: String { text("谁打来的", ja: "かけてきた相手", en: "Called By") }
    static var phoneWhen: String { text("什么时候", ja: "日時", en: "When") }
    static var phoneOutcomeLabel: String { text("结果", ja: "結果", en: "Result") }
    static var phoneCost: String { text("话费", ja: "通話料", en: "Cost") }
    static var phoneTold: String { text("可以说出的信息", ja: "伝えてよい情報", en: "What It May Say") }
    static var phoneNoRecording: String { text("没有录音，只留文字。", ja: "録音はありません。文字だけ残します。", en: "There's no recording, only text.") }
    static var phoneNothingSaid: String { text("这一次没有说上话", ja: "この回は会話がありませんでした", en: "Nobody spoke on this one") }

    static func phoneTry(_ number: Int) -> String { text("第 \(number) 次", ja: "\(number) 回目", en: "Try \(number)") }

    static func phoneLength(_ seconds: Int) -> String {
        Duration.seconds(seconds).formatted(.units(allowed: [.minutes, .seconds], width: .abbreviated))
    }

    static func phoneSpeaker(_ speaker: PhoneTurn.Speaker, in call: PhoneCall) -> String {
        switch speaker {
        case .shop where call.shop == nil: text("对方", ja: "相手", en: "Caller")
        case .shop: text("店家", ja: "お店", en: "Shop")
        case .himawari: "Himawari"
        case .ownerNote: text("只有 Himawari 看得到", ja: "Himawari だけに見えます", en: "Only Himawari sees this")
        }
    }
}
