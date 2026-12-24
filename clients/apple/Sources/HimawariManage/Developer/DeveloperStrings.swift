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
    static var developerRangeCustom: String { text("自定义…", ja: "期間を指定…", en: "Custom…") }
    static func developerJudgement(_ judgement: DeveloperJudgement) -> String {
        switch judgement {
        case .good: text("没问题", ja: "問題なし", en: "OK")
        case .bad: text("有问题", ja: "問題あり", en: "Problem")
        case .unsure: text("供参考", ja: "参考", en: "For reference")
        }
    }
    static var developerScatterTitle: String { text("你每说一句，多久开口", ja: "話しかけてから答え始めるまで", en: "Time to start answering") }
    static var developerScatterHint: String { text("点一个点看那一轮", ja: "点をタップするとその回を表示", en: "Tap a dot to see that run") }
    static func developerScatterSpoken(range: String, count: Int, slow: Int, seconds: Int) -> String {
        text(
            "\(range)，\(count) 轮，\(slow) 轮超过 \(seconds) 秒",
            ja: "\(range)、\(count) 回、\(seconds) 秒超え \(slow) 回",
            en: "\(range), \(count) runs, \(slow) over \(seconds) seconds")
    }
    static func developerSeconds(_ seconds: Int) -> String { text("\(seconds) 秒", ja: "\(seconds) 秒", en: "\(seconds) s") }
    static func developerRangeLine(from start: Date, to end: Date) -> String {
        let format = Date.FormatStyle()
            .month(.twoDigits).day(.twoDigits)
            .hour(.twoDigits(amPM: .omitted)).minute(.twoDigits)
        let left = start.formatted(format)
        let right = end.formatted(format)
        return text("\(left) 到 \(right)", ja: "\(left)〜\(right)", en: "\(left) to \(right)")
    }
}
