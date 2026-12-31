import Foundation
import HimawariCore

enum PhoneCallWords {
    static func stage(_ stage: PhoneLiveCall.Stage) -> String {
        switch stage {
        case .gettingReady: L.text("phone.live.stage.gettingReady")
        case .dialing: L.text("phone.live.stage.dialing")
        case .ringing: L.text("phone.live.stage.ringing")
        case .talking: L.text("phone.live.stage.talking")
        }
    }

    static func speaker(_ speaker: PhoneTurn.Speaker) -> String {
        switch speaker {
        case .shop: L.text("phone.live.shop")
        case .himawari: "Himawari"
        case .ownerNote: L.text("phone.live.noteOnly")
        }
    }

    static func owner(_ now: PhoneLiveCall.OwnerOnLine, takingOver: Bool) -> String? {
        switch now {
        case .no: takingOver ? L.text("phone.live.ownerComing") : nil
        case .coming: L.text("phone.live.ownerComing")
        case .yes: L.text(takingOver ? "phone.live.ownerTalking" : "phone.live.ownerElsewhere")
        }
    }

    static func notice(_ notice: PhoneLiveModel.Notice) -> String {
        switch notice {
        case .notHungUp: L.text("phone.live.failed.hangUp")
        case .notAnswered: L.text("phone.live.failed.answer")
        case .notWritten: L.text("phone.live.failed.note")
        case .noMicrophone: L.text("phone.live.failed.microphone")
        }
    }

    static func offer(_ offer: PhoneOffer, now: Date = Date()) -> String {
        [
            "\(day(offer.date, now: now)) \(offer.time)",
            L.format("phone.live.offer.people", offer.people),
            offer.yenPerPerson.map { L.format("phone.live.offer.price", $0.formatted()) },
            offer.otherTerms,
        ].compactMap { $0 }.joined(separator: L.text("phone.live.offer.join"))
    }

    static func day(_ day: String, now: Date = Date(), calendar: Calendar = .init(identifier: .gregorian), locale: Locale = .autoupdatingCurrent) -> String {
        let parts = day.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3, let date = calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2], hour: 12)) else { return day }
        let style = Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone).month(.abbreviated).day().weekday(.abbreviated)
        return date.formatted(calendar.isDate(date, equalTo: now, toGranularity: .year) ? style : style.year())
    }
}
