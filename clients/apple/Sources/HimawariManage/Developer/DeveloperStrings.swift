import Foundation

extension M {
    static var developerTitle: String { text("开发者", ja: "デベロッパ", en: "Developer") }
    static var developerUnavailable: String { text("读不到开发者数据", ja: "デベロッパ用のデータを読めません", en: "Couldn't read developer data") }
    static func developerPreset(_ preset: DeveloperPreset) -> String {
        switch preset {
        case .hour: text("1 小时", ja: "1 時間", en: "1 h")
        case .day: text("24 小时", ja: "24 時間", en: "24 h")
        case .week: text("7 天", ja: "7 日", en: "7 d")
        case .month: text("30 天", ja: "30 日", en: "30 d")
        case .custom: text("自定义", ja: "指定", en: "Custom")
        }
    }
    static var developerRangeTitle: String { text("时间范围", ja: "期間", en: "Time range") }
    static var developerRangeStart: String { text("开始", ja: "開始", en: "Start") }
    static var developerRangeEnd: String { text("结束", ja: "終了", en: "End") }
    static var developerRangeSecond: String { text("秒", ja: "秒", en: "Second") }
    static func developerRangeLine(from start: Date, to end: Date) -> String {
        let format = Date.FormatStyle()
            .month(.twoDigits).day(.twoDigits)
            .hour(.twoDigits(amPM: .omitted)).minute(.twoDigits).second(.twoDigits)
        let left = start.formatted(format)
        let right = end.formatted(format)
        return text("\(left) 到 \(right)", ja: "\(left)〜\(right)", en: "\(left) to \(right)")
    }
}
