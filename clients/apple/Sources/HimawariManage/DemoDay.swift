#if DEBUG
import Foundation
import HimawariCore

public enum DemoDay: Sendable {
    case full, busy, waiting, quiet, many, empty

    @MainActor
    var timers: TimersStore { self == .full ? .demo() : .demo(coming()) }

    @MainActor
    var owed: OwedStore { OwedStore(items: self == .waiting ? [Self.podcast()] : []) }

    @MainActor
    var doneActions: DoneActionsStore {
        switch self {
        case .full: .demo()
        case .busy: .demo([Self.meeting()])
        case .waiting, .quiet, .many, .empty: .demo([])
        }
    }

    @MainActor
    public var actions: DeviceActionsModel {
        self == .waiting ? .demoLetterToHotel() : .demo(empty: self != .full)
    }

    @MainActor
    public var readyToAsk: Int { owed.answerable.count }

    private func coming(now: Date = Date(), calendar: Calendar = .current) -> [OwnerTimer] {
        let nextHour = calendar.dateInterval(of: .hour, for: now)?.end ?? now
        func soon(_ hours: Double) -> Date { nextHour.addingTimeInterval(hours * 3_600) }
        func on(_ days: Int, _ hour: Int, _ minute: Int = 0) -> Date {
            let day = calendar.date(byAdding: .day, value: days, to: calendar.startOfDay(for: now)) ?? now
            return calendar.date(bySettingHour: hour, minute: minute, second: 0, of: day) ?? day
        }
        func remind(_ id: String, _ title: String?, _ task: String, _ at: Date) -> OwnerTimer {
            OwnerTimer(timerId: "day-\(id)", kind: .reminder, title: title, task: task, schedule: "", createdBy: .owner, nextAt: at, createdAt: now)
        }
        func work(_ id: String, _ title: String, _ task: String, _ at: Date, everyDay: Bool = false) -> OwnerTimer {
            OwnerTimer(timerId: "day-\(id)", kind: everyDay ? .recurring : .followUp, title: title, task: task, schedule: everyDay ? "每天" : "", repeats: everyDay ? .day : nil, createdBy: .agreed, nextAt: at, runBudgetMicros: 20_000, createdAt: now)
        }
        let plants = "阳台的三盆植物该浇水了，绿萝少浇一点，另外两盆浇透"
        let news = work("news", "AI 新闻简报", "最近 24 小时里 AI 领域的重要新闻，挑五条", soon(1), everyDay: true)
        let hotel = work("hotel", "跟进酒店回信", "看酒店有没有回早到入住的邮件，没有回就再写一封", on(1, 9))
        return switch self {
        case .full, .empty: []
        case .busy: [remind("plants", "给植物浇水", plants, soon(0)), news, hotel]
        case .waiting: [news]
        case .quiet: [remind("water", "交水费", "水费单月底到了，去便利店交，单子在玄关抽屉里", on(5, 9))]
        case .many:
            [
                remind("pressure", "吃晚饭前量血压", "晚饭前量一次血压，把两个数字记到本子上", soon(0)),
                remind("coat", nil, "取干洗店的大衣，记得带上取衣单，顺便问一下那条围巾上的咖啡印能不能一起洗掉，要多少钱、几天能取", soon(0.5)),
                news,
                remind("plants", nil, plants, soon(1.5)),
                work("weather", "看东京天气", "看东京今天的天气，出门前告诉他穿什么", on(1, 7, 30), everyDay: true),
                remind("grandma", "给奶奶打电话拜年", "上午十点给奶奶打电话拜年，问问腿好点没有", on(1, 10)),
                work("hotel", "跟进酒店回信", "看酒店有没有回早到入住的邮件，没有回就再写一封", on(1, 15)),
            ]
        }
    }

    private static func podcast(now: Date = Date()) -> OwedThing {
        let asked = now.addingTimeInterval(-7 * 86_400)
        let options = try? JSONDecoder().decode(MessageOptions.self, from: Data(#"{"setId":"set-podcast","items":[{"optionId":"go","label":"现在办","state":"open"}]}"#.utf8))
        return OwedThing(
            itemId: "owed-podcast",
            status: .asked,
            what: "把播客转成文字",
            missing: "转写声音",
            progress: "播客的链接找到了",
            requests: [OwedThing.Request(messageId: "m-podcast", threadId: "thread-main", saidAt: asked, text: "把这集播客转成文字")],
            question: options.map { OwedThing.Question(threadId: "thread-main", messageId: "m-podcast-ask", optionId: "go", options: $0) },
            createdAt: asked,
            updatedAt: now
        )
    }

    private static func meeting(now: Date = Date()) -> DoneAction {
        func same(_ text: String) -> DoneAction.Detail { DoneAction.Detail(zh: text, en: text, ja: text) }
        return DoneAction(
            entryId: "action-meeting",
            threadId: "thread-main",
            tool: "device_action",
            detail: same("改日历上的事"),
            title: "改好周五的会议时间",
            state: .done,
            undo: .available,
            basis: .approved,
            createdAt: now,
            settledAt: now,
            name: same("设备操作"),
            thing: DoneAction.Thing(text: same("改好周五的会议时间")),
            source: DoneAction.Source(label: same("你在对话里说"), at: now),
            undoAction: DoneAction.UndoAction(label: same("把设备改回去"), destructive: false, done: same("已把设备改回去"))
        )
    }
}
#endif
