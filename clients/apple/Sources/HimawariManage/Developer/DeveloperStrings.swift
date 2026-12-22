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
    static var developerExpanded: String { text("已展开", ja: "展開中", en: "Expanded") }
    static var developerCollapsed: String { text("已收起", ja: "折りたたみ中", en: "Collapsed") }
    static func developerTenThousands(_ count: Int) -> String {
        text("\(count) 万", ja: "\(count) 万", en: "\(count * 10)k")
    }
    static func developerPerSecond(_ amount: String) -> String {
        text("\(amount)/秒", ja: "\(amount)/秒", en: "\(amount)/s")
    }
    static func developerMonthlyCap(_ amount: String) -> String {
        text("每月上限 \(amount)", ja: "月の上限 \(amount)", en: "Monthly cap \(amount)")
    }
    static func developerBudgetSpoken(spent: String, forecast: String, cap: String) -> String {
        text(
            "本月到昨天花了 \(spent)，月底预计 \(forecast)，每月上限 \(cap)",
            ja: "今月は昨日までに \(spent)、月末の見込み \(forecast)、月の上限 \(cap)",
            en: "Spent \(spent) this month through yesterday, \(forecast) expected by month end, cap \(cap)")
    }
    static var developerTimelineTitle: String { text("曲线", ja: "推移", en: "Trend") }
    static func developerTimelineRange(from start: String, to end: String) -> String {
        text("\(start) 到 \(end)", ja: "\(start) から \(end)", en: "\(start) to \(end)")
    }
    static func developerTimelineEmpty(_ range: String) -> String {
        text("\(range)，没有数据", ja: "\(range)、データなし", en: "\(range), no data")
    }
    static func developerTimelineSpoken(range: String, latest: String, low: String, high: String, target: String?, red: Int) -> String {
        let zhTarget = target.map { "，目标 \($0)" } ?? ""
        let jaTarget = target.map { "、目標 \($0)" } ?? ""
        let enTarget = target.map { ", target \($0)" } ?? ""
        let zhRed = red > 0 ? "，\(red) 个点超线" : ""
        let jaRed = red > 0 ? "、\(red) 点が基準外" : ""
        let enRed = red > 0 ? ", \(red) past the line" : ""
        return text(
            "\(range)，最新 \(latest)，最低 \(low)，最高 \(high)\(zhTarget)\(zhRed)",
            ja: "\(range)、最新 \(latest)、最低 \(low)、最高 \(high)\(jaTarget)\(jaRed)",
            en: "\(range), latest \(latest), low \(low), high \(high)\(enTarget)\(enRed)")
    }
    static var developerContextFree: String { text("离自动压缩还剩", ja: "自動圧縮まで残り", en: "Left before auto-compaction") }
    static func developerContextMark(_ mark: String) -> String {
        switch mark {
        case "hit": text("命中", ja: "ヒット", en: "Cached")
        case "partial": text("部分命中", ja: "一部ヒット", en: "Partly cached")
        default: text("全价", ja: "全額", en: "Full price")
        }
    }
    static var developerRangeTitle: String { text("时间范围", ja: "期間", en: "Time range") }
    static var developerRangeStart: String { text("开始", ja: "開始", en: "Start") }
    static var developerRangeEnd: String { text("结束", ja: "終了", en: "End") }
    static var developerRangeSecond: String { text("秒", ja: "秒", en: "Second") }
    static func developerContextTokens(_ tokens: String) -> String {
        text("\(tokens) token", ja: "\(tokens) トークン", en: "\(tokens) tokens")
    }
    static func developerContextShare(_ share: String) -> String {
        text("占 \(share)", ja: "全体の \(share)", en: "\(share) of the context")
    }
    static func spokenList(_ parts: [String?]) -> String {
        parts.compactMap { $0 }.joined(separator: text("，", ja: "、", en: ", "))
    }
    static var developerScatterTitle: String { text("每一轮出第一个字的时间", ja: "各回の最初の文字までの時間", en: "Time to first word for each run") }
    static func developerScatterSpoken(range: String, count: Int, slow: Int, seconds: Int) -> String {
        text(
            "\(range)，\(count) 轮，\(slow) 轮超过 \(seconds) 秒",
            ja: "\(range)、\(count) 回、\(seconds) 秒超え \(slow) 回",
            en: "\(range), \(count) runs, \(slow) over \(seconds) seconds")
    }
    static var developerScatterHint: String { text("在图上拖选一段看轮次", ja: "グラフをドラッグして範囲内の回を表示", en: "Drag across the chart to list runs") }
    static var developerScatterClear: String { text("清除", ja: "クリア", en: "Clear") }
    static var developerScatterEmpty: String { text("这一段没有轮次", ja: "この範囲に回はありません", en: "No runs in this span") }
    static func developerScatterSpan(from start: String, to end: String, count: Int) -> String {
        text("\(start) – \(end) · \(count) 轮", ja: "\(start) – \(end) · \(count) 回", en: "\(start) – \(end) · \(count) runs")
    }
    static func developerScatterLead(seconds: Int, count: Int, parts: [(String, Int)]) -> String {
        let zh = parts.map { "\($0.0) \($0.1) 轮" }.joined(separator: "，")
        let ja = parts.map { "\($0.0) \($0.1) 回" }.joined(separator: "、")
        let en = parts.map { "\($0.0) \($0.1)" }.joined(separator: ", ")
        return text(
            "超过 \(seconds) 秒的 \(count) 轮里，最大头是：\(zh)",
            ja: "\(seconds) 秒を超えた \(count) 回で一番大きいのは：\(ja)",
            en: "Of \(count) runs over \(seconds) s, most time went to: \(en)")
    }
    static func developerScatterMore(_ count: Int) -> String {
        text("还有 \(count) 轮，拖窄一点或放大时间范围", ja: "ほかに \(count) 回。範囲を狭めるか期間を広げてください", en: "\(count) more. Narrow the span or widen the time range")
    }
    static func developerSeconds(_ seconds: Int) -> String { "\(seconds)s" }
    static func developerRangeLine(from start: Date, to end: Date) -> String {
        let format = Date.FormatStyle()
            .month(.twoDigits).day(.twoDigits)
            .hour(.twoDigits(amPM: .omitted)).minute(.twoDigits).second(.twoDigits)
        let left = start.formatted(format)
        let right = end.formatted(format)
        return text("\(left) 到 \(right)", ja: "\(left)〜\(right)", en: "\(left) to \(right)")
    }
}
