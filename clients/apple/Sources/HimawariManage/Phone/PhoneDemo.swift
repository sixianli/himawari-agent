import Foundation
import HimawariCore

@MainActor
private final class PhoneDemoServer {
    var phone: HimawariPhone

    init(phone: HimawariPhone) {
        self.phone = phone
    }
}

extension PhoneStore {
    static let demoBookedId = "call-booked"
    static let demoMessageId = "call-message"

    static func demo(paused: Bool = false, refusing: Bool = true, calls: [PhoneCallRecord] = demoCalls()) -> PhoneStore {
        let refused = HimawariPhone.ShopRefusingAi(number: "+81300000001", shownNumber: "03-0000-0001", shop: "鳥まさ", refusedAt: demoTime(days: -1, 17, 20))
        let shown = PhoneDemoServer(phone: HimawariPhone(number: "050-0000-0000", paused: paused, spentYen: 33, heldYen: 0, mostYenAMonth: 1_500, shopsRefusingAi: refusing ? [refused] : []))
        return PhoneStore(
            backend: PhoneBackend(
                phone: { shown.phone },
                calls: { _ in PhoneCalls(calls: calls.map(\.call), more: nil) },
                record: { callId in
                    guard let record = calls.first(where: { $0.call.callId == callId }) else { throw ManageGatewayError.rejected(status: 404, code: nil) }
                    return record
                },
                change: { shown.phone.paused = $0 },
                limit: { shown.phone.mostYenAMonth = $0 },
                allow: { shop in shown.phone.shopsRefusingAi.removeAll { $0.id == shop.id } }
            ),
            phone: shown.phone
        )
    }

    private static func demoTime(days: Int, _ hour: Int, _ minute: Int, now: Date = Date(), calendar: Calendar = .current) -> Date {
        let day = calendar.date(byAdding: .day, value: days, to: calendar.startOfDay(for: now)) ?? now
        return calendar.date(bySettingHour: hour, minute: minute, second: 0, of: day) ?? day
    }

    static func demoCalls() -> [PhoneCallRecord] {
        func record(_ id: String, _ shop: String, _ number: String, at: Date, _ result: PhoneCallResult, _ tries: [PhoneCallRecord.Attempt]) -> PhoneCallRecord {
            PhoneCallRecord(
                call: PhoneCall(callId: id, shop: shop, number: number, at: at, result: result, yen: 11 * tries.count),
                asked: .init(purpose: "周六晚上两位的位子", bookingName: "ハヤシ", callbackNumber: "050-0000-0000"),
                tries: tries
            )
        }
        let booked = demoTime(days: 0, 15, 2)
        let refused = demoTime(days: -1, 17, 20)
        let message = demoTime(days: 0, 16, 40)
        return [
            PhoneCallRecord(call: PhoneCall(callId: demoMessageId, direction: .received, shop: "鮨みなと", number: "03-0000-0000", at: message, result: .leftMessage), tries: [
                .init(at: message, talkedForSeconds: 32, result: .leftMessage, said: [
                    PhoneTurn(speaker: .himawari, words: "お電話ありがとうございます。林のAIの電話係です。ご用件を文字で記録して、本人に伝えます。このままお話しください。", meaning: "感谢来电。我是替林接电话的 AI，会把您说的记成文字转告本人，请直接说。"),
                    PhoneTurn(speaker: .shop, words: "鮨みなとです。土曜日は駐車場が工事中ですので、電車でお越しください。", meaning: "这里是鮨みなと。周六停车场在施工，请坐电车来。"),
                    PhoneTurn(speaker: .himawari, words: "かしこまりました。本人に伝えます。失礼いたします。", meaning: "好的，我会转告本人。再见。"),
                ]),
            ]),
            record(demoBookedId, "鮨みなと", "03-0000-0000", at: booked, .booked, [
                .init(at: booked.addingTimeInterval(-1_800), talkedForSeconds: 0, result: .noAnswer),
                .init(at: booked, talkedForSeconds: 81, result: .booked, agreed: PhoneOffer(date: "2027-01-16", time: "18:30", people: 2), said: [
                    PhoneTurn(speaker: .shop, words: "はい、鮨みなとです。", meaning: "您好，鮨みなと。"),
                    PhoneTurn(speaker: .himawari, words: "お忙しいところ失礼します。私は林の代わりにお電話しているAIの電話係です。会話は文字で記録しています。", meaning: "打扰了。我是替林打电话的 AI，会话会用文字记录。"),
                    PhoneTurn(speaker: .shop, words: "十八時半でしたらお席ご用意できます。", meaning: "18 点半有位。"),
                    PhoneTurn(speaker: .ownerNote, words: "问问有没有吧台"),
                    PhoneTurn(speaker: .himawari, words: "ありがとうございます。十八時半でお願いします。", meaning: "谢谢，那就 18 点半。"),
                ]),
            ]),
            record("call-refused", "鳥まさ", "03-0000-0001", at: refused, .takesNoAi, [
                .init(at: refused, talkedForSeconds: 24, result: .takesNoAi, said: [
                    PhoneTurn(speaker: .shop, words: "すみません、AIからのご予約はお受けしていません。", meaning: "不好意思，我们不接 AI 的预订。"),
                ]),
            ]),
        ]
    }
}

extension PhoneCards {
    static func demo(_ callId: String, overMonth: Bool, callsLater: Bool) -> PhoneCards {
        let shown = PhoneCardDemoServer(callId: callId, overMonth: overMonth, callsLater: callsLater)
        return PhoneCards(read: { _ in try shown.card() }, send: { _, change in shown.take(change) })
    }
}

@MainActor
private final class PhoneCardDemoServer {
    private struct Shown: Encodable {
        struct Agreement: Encodable {
            var times = [["date": "2027-01-16", "earliest": "18:00", "latest": "19:30"]]
            let fewestPeople = 2
            let mostPeople = 2
            var mostYenPerPerson: Int?
        }

        let callId: String
        var revision = 1
        let shop = "鮨みなと"
        let number = "03-0000-0000"
        let numberFrom = "https://sushi.example/access"
        let purpose = "1 月 16 日周六，两位的位子"
        var agreeTo = Agreement()
        let onBehalfOf = "林"
        let bookingName = "ハヤシ"
        let callbackNumber = "050-0000-0000"
        var alsoTell = [["what": "过敏", "value": "虾"]]
        let opening = [
            "words": "お忙しいところ失礼いたします。私は林の代わりにお電話しているAIの電話係です。会話は文字で記録しております。一月十六日の土曜日、十九時から二名で予約できますでしょうか。",
            "meaning": "打扰了。我是替林打电话的 AI，会话会用文字记录。1 月 16 日周六 19 点，两位，能订吗？",
        ]
        let timeZone = "Asia/Tokyo"
        var callAt: String?
        var callAtReason: String? = "没到饭点"
        var tries = 2
        let mostTries = 5
        let retryAfterMinutes = 30
        let mostYen = 22
        let monthYen: Int
        let mostYenAMonth = 1_500
        let overMonth: Bool
    }

    private var shown: Shown

    init(callId: String, overMonth: Bool, callsLater: Bool) {
        shown = Shown(callId: callId, callAt: callsLater ? Self.written(Self.tomorrowAfternoon) : nil, monthYen: overMonth ? 1_490 : 11, overMonth: overMonth)
    }

    func card() throws -> PhoneCard {
        try PhoneCard.decode(JSONEncoder().encode(["payload": shown]))
    }

    func take(_ change: PhoneCardChange) {
        shown.revision += 1
        shown.agreeTo.times = (change.times ?? []).map { ["date": $0.date, "earliest": $0.earliest, "latest": $0.latest] }
        shown.agreeTo.mostYenPerPerson = change.mostYenPerPerson
        shown.alsoTell.removeAll { told in !change.alsoTell.contains { $0 == told["what"] } }
        shown.callAt = change.callAt.map(Self.written)
        shown.callAtReason = nil
        shown.tries = change.tries
    }

    private static var tomorrowAfternoon: Date {
        var shop = Calendar(identifier: .gregorian)
        shop.timeZone = TimeZone(identifier: "Asia/Tokyo") ?? .current
        let tomorrow = shop.startOfDay(for: Date()).addingTimeInterval(86_400)
        return shop.date(bySettingHour: 15, minute: 0, second: 0, of: tomorrow) ?? tomorrow
    }

    private static func written(_ date: Date) -> String { date.formatted(.iso8601) }
}
