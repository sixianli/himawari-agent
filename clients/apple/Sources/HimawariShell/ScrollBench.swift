#if DEBUG && os(iOS)
import HimawariChat
import HimawariCore
import HimawariDesign
import HimawariManage
import SwiftUI
import UIKit

enum ScrollBench {
    static let argument = "-HimawariScrollBench"
    static let secondsKey = "HimawariScrollSeconds"
    static let resultFile = "himawari-scroll-bench.json"
    static let startedFile = "himawari-scroll-bench.started"
    static let sampledFile = "himawari-scroll-bench.sampled"
    static let speed: CGFloat = 2400
    static let settleSeconds = 3.0
    static let settleChecks = 15
    static let quietChecks = 3

    static let sheetMemories = 120
    static let sheetModels = 40
    static let parentRedrawSeconds = 0.5
    static let idleSeconds = 6.0
    static let baselineRows = 400
    static let feedChanges = 40
    static let feedChangesWhileSampled = 1000
    static let feedWaitSeconds = 0.15
    static let feedMovingSeconds = 0.25
    static let feedReadsAt = 0.6

    enum Target: Equatable {
        case chat(DemoChatFixtures.ScrollLoad, systemFont: Bool)
        case sheet(SheetPage, overChat: Bool, parentRedraws: Bool)
        case idle(IdleScene, still: Bool)
        case feed(DemoFeed, moving: Bool)
        case baseline

        init?(rawValue: String) {
            if rawValue == "baseline" {
                self = .baseline
                return
            }
            if let load = DemoChatFixtures.ScrollLoad(rawValue: rawValue) {
                self = .chat(load, systemFont: false)
                return
            }
            let parts = rawValue.split(separator: "-").map(String.init)
            if parts.count == 2, parts[1] == "systemfont", let load = DemoChatFixtures.ScrollLoad(rawValue: parts[0]) {
                self = .chat(load, systemFont: true)
                return
            }
            guard parts.count >= 2, parts.count <= 3 else { return nil }
            let modifier = parts.count == 3 ? parts[2] : nil
            switch parts[0] {
            case "sheet":
                guard let page = SheetPage(rawValue: parts[1]) else { return nil }
                switch modifier {
                case nil: self = .sheet(page, overChat: true, parentRedraws: true)
                case "alone": self = .sheet(page, overChat: false, parentRedraws: true)
                case "still": self = .sheet(page, overChat: false, parentRedraws: false)
                default: return nil
                }
            case "idle":
                guard let scene = IdleScene(rawValue: parts[1]) else { return nil }
                switch modifier {
                case nil: self = .idle(scene, still: false)
                case "still": self = .idle(scene, still: true)
                default: return nil
                }
            case "feed":
                guard let feed = DemoFeed(rawValue: parts[1]) else { return nil }
                switch modifier {
                case nil: self = .feed(feed, moving: false)
                case "moving": self = .feed(feed, moving: true)
                default: return nil
                }
            default:
                return nil
            }
        }
    }

    enum SheetPage: String {
        case memory
        case models
        case her
        case stack
        case list
    }

    enum IdleScene: String {
        case realistic
        case answering
        case background

        var state: DemoChatState {
            switch self {
            case .realistic: DemoChatFixtures.scrollLoad(.realistic)
            case .answering: DemoChatFixtures.answering()
            case .background: DemoChatFixtures.backgroundWork()
            }
        }
    }

    static var requestedLabel: String? {
        let arguments = ProcessInfo.processInfo.arguments
        guard let index = arguments.firstIndex(of: argument), arguments.indices.contains(index + 1) else { return nil }
        return arguments[index + 1]
    }

    static var requested: Target? {
        requestedLabel.flatMap(Target.init(rawValue:))
    }

    static func markStarted() {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(startedFile)
        try? Data().write(to: file, options: .atomic)
    }

    static func needsChange(after made: Int) -> Bool {
        if made < feedChanges { return true }
        guard UserDefaults.standard.double(forKey: secondsKey) > 0, made < feedChangesWhileSampled else { return false }
        return !FileManager.default.fileExists(atPath: FileManager.default.temporaryDirectory.appendingPathComponent(sampledFile).path)
    }

    static func write(_ report: ScrollReport, load: String) {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(resultFile)
        let data = (try? JSONSerialization.data(withJSONObject: report.json(load: load), options: [.sortedKeys])) ?? Data()
        try? data.write(to: file, options: .atomic)
    }
}

struct ScrollBenchView: View {
    let target: ScrollBench.Target
    let label: String

    init(target: ScrollBench.Target, label: String) {
        self.target = target
        self.label = label
    }

    var body: some View {
        switch target {
        case .chat(let load, let systemFont):
            ChatScrollBench(load: load, systemFont: systemFont, label: label)
        case .sheet(let page, let overChat, let parentRedraws):
            SheetScrollBench(page: page, overChat: overChat, parentRedraws: parentRedraws, label: label)
        case .idle(let scene, let still):
            IdleBench(scene: scene, still: still, label: label)
        case .feed(let feed, let moving):
            FeedBench(feed: feed, moving: moving, label: label)
        case .baseline:
            BaselineBench(label: label)
        }
    }
}

struct FeedCost {
    private(set) var processor: [Double] = []
    private(set) var pages: [Int] = []
    private(set) var parts: [Int] = []
    private(set) var work: [String: Double] = [:]

    mutating func add(_ spent: MainWorkTotals) {
        processor.append((spent.processor?.thread ?? 0) * 1000)
        pages.append(spent.notes["chat-view", default: 0])
        parts.append(spent.notes["chat-part", default: 0])
        work.merge(spent.seconds, uniquingKeysWith: +)
    }

    var json: [String: Any] {
        let sorted = processor.sorted()
        let tenths = { (value: Double) in (value * 10).rounded() / 10 }
        return [
            "changes": processor.count,
            "mainCpuMsMedian": sorted.isEmpty ? 0 : tenths(sorted[sorted.count / 2]),
            "mainCpuMsWorst": tenths(sorted.last ?? 0),
            "mainCpuMsEach": processor.map(tenths),
            "chatViewsEach": pages,
            "chatPartsEach": parts,
            "workMsPerChange": work.mapValues { ($0 * 100_000 / Double(max(1, processor.count))).rounded() / 100 },
        ]
    }
}

private struct FeedBench: View {
    let feed: DemoFeed
    let moving: Bool
    let label: String
    @State private var store = ChatStore.demo(DemoChatFixtures.feedLoad())
    @State private var redraws = 0

    var body: some View {
        let redraw = redraws
        ChatView(store: store, threadId: DemoChatFixtures.osakaThreadId, openHerPage: { _ = redraw })
            .environment(\.listClock, DemoChatFixtures.now)
            .environment(\.stillFrames, true)
            .task {
                try? await Task.sleep(for: .seconds(ScrollBench.settleSeconds))
                ScrollBench.write(moving ? await whileMoving() : await atRest(), load: label)
            }
    }

    private func change(_ index: Int) {
        if feed == .redraw { redraws += 1 }
        store.demoFeed(feed, index)
    }

    private func whileMoving() async -> ScrollReport {
        let feeding = Task {
            var index = 1
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(ScrollBench.feedMovingSeconds))
                change(index)
                index += 1
            }
        }
        let report = await ScrollDriver(speed: ScrollBench.speed).run()
        feeding.cancel()
        return report
    }

    private func atRest() async -> ScrollReport {
        var report = ScrollReport()
        guard let list = ScrollDriver.largestScrollView(inSheet: false) else {
            report.problem = "no scroll view"
            return report
        }
        list.delegate?.scrollViewWillBeginDragging?(list)
        list.setContentOffset(CGPoint(x: 0, y: list.contentSize.height * ScrollBench.feedReadsAt), animated: false)
        list.delegate?.scrollViewDidEndDragging?(list, willDecelerate: false)
        try? await Task.sleep(for: .seconds(ScrollBench.settleSeconds))
        let parkedAt = list.contentOffset.y
        var cost = FeedCost()
        report.cpu.start()
        ScrollBench.markStarted()
        var index = 0
        while ScrollBench.needsChange(after: index) {
            index += 1
            let before = MainWork.shared.reading()
            change(index)
            try? await Task.sleep(for: .seconds(ScrollBench.feedWaitSeconds))
            cost.add(MainWork.shared.reading().since(before))
        }
        report.cpu.stop()
        report.contentHeight = list.contentSize.height
        report.reachedTop = true
        report.feed = cost
        if abs(list.contentOffset.y - parkedAt) > 1 { report.problem = "the reader was moved from \(parkedAt) to \(list.contentOffset.y)" }
        return report
    }
}

private struct BaselineBench: View {
    let label: String

    var body: some View {
        List(0..<ScrollBench.baselineRows, id: \.self) { row in
            Text("Row \(row)")
        }
        .task {
            try? await Task.sleep(for: .seconds(ScrollBench.settleSeconds))
            ScrollBench.write(await ScrollDriver(speed: ScrollBench.speed).run(), load: label)
        }
    }
}

private struct IdleBench: View {
    let still: Bool
    let label: String
    @State private var store: ChatStore

    init(scene: ScrollBench.IdleScene, still: Bool, label: String) {
        self.still = still
        self.label = label
        _store = State(initialValue: .demo(scene.state))
    }

    var body: some View {
        ChatView(store: store, threadId: DemoChatFixtures.osakaThreadId, openHerPage: {})
            .environment(\.listClock, DemoChatFixtures.now)
            .environment(\.stillFrames, still)
            .task {
                try? await Task.sleep(for: .seconds(ScrollBench.settleSeconds))
                ScrollBench.write(await IdleDriver(seconds: ScrollBench.idleSeconds).run(), load: label)
            }
    }
}

private struct ChatScrollBench: View {
    let label: String
    @State private var store: ChatStore

    init(load: DemoChatFixtures.ScrollLoad, systemFont: Bool, label: String) {
        self.label = label
        AnswerFontBench.systemFont = systemFont
        _store = State(initialValue: .demo(DemoChatFixtures.scrollLoad(load)))
    }

    var body: some View {
        ChatView(store: store, threadId: DemoChatFixtures.osakaThreadId)
            .environment(\.listClock, DemoChatFixtures.now)
            .task {
                try? await Task.sleep(for: .seconds(ScrollBench.settleSeconds))
                ScrollBench.write(await ScrollDriver(speed: ScrollBench.speed).run(), load: label)
            }
    }
}

@MainActor
@Observable
private final class BenchWork {
    var rounds = 1
    var deeper: HerOpening?
}

private struct SheetScrollBench: View {
    let page: ScrollBench.SheetPage
    let overChat: Bool
    let parentRedraws: Bool
    let label: String
    @State private var store = ChatStore.demo(DemoChatFixtures.scrollLoad(.realistic))
    @State private var open = false
    @State private var redraws = 0
    @State private var work = BenchWork()

    var body: some View {
        let redraw = redraws
        Group {
            if overChat {
                ChatView(store: store, threadId: DemoChatFixtures.osakaThreadId, openHerPage: { _ = redraw })
            } else {
                Color.clear
            }
        }
        .environment(\.listClock, DemoChatFixtures.now)
        .sheet(isPresented: $open) {
            StableContent(key: page) {
                sheet.presentationDetents([.large])
            }
        }
        .task {
            try? await Task.sleep(for: .seconds(ScrollBench.settleSeconds))
            if overChat { _ = await ScrollDriver(speed: ScrollBench.speed).run() }
            let buildsBeforeOpening = PageBuilds.total
            open = true
            let opening = await IdleDriver(seconds: ScrollBench.settleSeconds).run()
            await settle(since: buildsBeforeOpening)
            if page == .stack {
                var report = await goDeeper()
                report.opening = opening.up
                ScrollBench.write(report, load: label)
                return
            }
            let redrawing = parentRedraws
            let ticking = Task {
                while redrawing, !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(ScrollBench.parentRedrawSeconds))
                    redraws += 1
                    work.rounds += 1
                }
            }
            var report = await ScrollDriver(speed: ScrollBench.speed, inSheet: true).run()
            report.opening = opening.up
            ticking.cancel()
            ScrollBench.write(report, load: label)
        }
    }

    private func goDeeper() async -> ScrollReport {
        let covered = PageBuilds.byTitle
        work.deeper = ManageBench.deeperPage
        var report = await IdleDriver(seconds: ScrollBench.settleSeconds).run()
        let rebuilt = covered.map { (title: $0.key, times: PageBuilds.byTitle[$0.key, default: 0] - $0.value) }.filter { $0.times > 0 }
        report.cpu.coveredPageBuilds = rebuilt.reduce(0) { $0 + $1.times }
        report.cpu.coveredPagesRebuilt = rebuilt.map(\.title).sorted()
        report.reachedTop = PageBuilds.byTitle.count > covered.count
        if !report.reachedTop { report.problem = "no deeper page opened" }
        return report
    }

    private func settle(since before: Int) async {
        var seen = before
        var quiet = 0
        for _ in 0 ..< ScrollBench.settleChecks {
            let now = PageBuilds.total
            quiet = now == seen ? quiet + 1 : 0
            if quiet >= ScrollBench.quietChecks, now > before || page == .list { return }
            seen = now
            try? await Task.sleep(for: .seconds(1))
        }
    }

    @ViewBuilder private var sheet: some View {
        switch page {
        case .memory: ManageBench.memoryPage(count: ScrollBench.sheetMemories)
        case .models: ManageBench.modelPage(count: ScrollBench.sheetModels)
        case .her: ManageBench.herPage { [work] in work.rounds }
        case .stack: ManageBench.stackedPages { [work] in work.deeper }
        case .list:
            List(0..<ScrollBench.baselineRows, id: \.self) { row in
                Text("Row \(row)")
            }
        }
    }
}

struct FrameLog {
    var frames = 0
    var seconds: Double = 0
    var hitches = 0
    var hitchSeconds: Double = 0
    var worst: Double = 0
    var durations: [Double] = []
    var late: [(milliseconds: Int, work: String)] = []
    static let lateFramesNamed = 8

    mutating func add(_ delta: Double, expected: Double, work: MainWorkTotals) {
        frames += 1
        seconds += delta
        durations.append(delta)
        worst = max(worst, delta)
        if delta > expected * 1.5 {
            hitches += 1
            hitchSeconds += delta - expected
            if delta - expected >= ScrollHitchTally.namedFromSeconds {
                late.append((Int((delta * 1000).rounded()), work.label))
            }
        }
    }

    var json: [String: Any] {
        let sorted = durations.sorted()
        let p95 = sorted.isEmpty ? 0 : sorted[min(sorted.count - 1, Int(Double(sorted.count) * 0.95))]
        return [
            "frames": frames,
            "seconds": (seconds * 1000).rounded() / 1000,
            "hitches": hitches,
            "hitchMs": (hitchSeconds * 1000).rounded(),
            "hitchRatioMsPerS": seconds > 0 ? ((hitchSeconds * 1000 / seconds) * 10).rounded() / 10 : 0,
            "worstFrameMs": (worst * 1000 * 10).rounded() / 10,
            "p95FrameMs": (p95 * 1000 * 10).rounded() / 10,
            "lateFrames": late.sorted { $0.milliseconds > $1.milliseconds }.prefix(Self.lateFramesNamed).map { "\($0.milliseconds) \($0.work)" },
        ]
    }
}

struct CPUSpan {
    var mainSeconds: Double = 0
    var processSeconds: Double = 0
    var wallSeconds: Double = 0
    var sizingSeconds: Double = 0
    var sizings = 0
    var configureSeconds: Double = 0
    var configures = 0
    var layoutSeconds: Double = 0
    var longestLayoutSeconds: Double = 0
    var answerLayoutsBuilt = 0
    var mostSizingsOfOneRow = 0
    var pageBuilds = 0
    var coveredPageBuilds: Int?
    var coveredPagesRebuilt: [String] = []
    var chatViewBuilds = 0
    var chatPartBuilds = 0
    var listUpdates = 0
    var listChanges = 0
    private var listAtStart = (updates: 0, changes: 0)
    private var chatViewsAtStart = 0
    private var chatPartsAtStart = 0
    var mostRowsBuiltForOlder: Int?
    var jumpButtonsBuilt = 0
    private var jumpButtonsAtStart = 0
    private var answerLayoutsAtStart = 0
    private var pageBuildsAtStart = 0
    private var started: (processor: ProcessorTime?, wall: CFTimeInterval)?
    private var cellsAtStart: (sizing: Double, sizings: Int, configure: Double, configures: Int, layout: Double)?

    @MainActor
    mutating func start() {
        let cost = TranscriptCost.shared
        cellsAtStart = (cost.sizingSeconds, cost.sizings, cost.configureSeconds, cost.configures, cost.layoutSeconds)
        listAtStart = (cost.listUpdates, cost.listChanges)
        cost.resetLongest()
        cost.countSizingsPerRow()
        cost.forgetOlderArrivals()
        jumpButtonsAtStart = Self.jumpButtonsSoFar
        answerLayoutsAtStart = cost.answerLayoutsBuiltWhileShowing
        pageBuildsAtStart = PageBuilds.total
        chatViewsAtStart = Self.chatViewsSoFar
        chatPartsAtStart = Self.chatPartsSoFar
        started = (ProcessorTime.used(), CACurrentMediaTime())
    }

    @MainActor
    mutating func stop() {
        guard let started else { return }
        if let before = started.processor, let used = ProcessorTime.used()?.since(before) {
            mainSeconds = used.thread
            processSeconds = used.process
        }
        wallSeconds = CACurrentMediaTime() - started.wall
        self.started = nil
        pageBuilds = PageBuilds.total - pageBuildsAtStart
        chatViewBuilds = Self.chatViewsSoFar - chatViewsAtStart
        chatPartBuilds = Self.chatPartsSoFar - chatPartsAtStart
        jumpButtonsBuilt = Self.jumpButtonsSoFar - jumpButtonsAtStart
        if let cellsAtStart {
            let cost = TranscriptCost.shared
            listUpdates = cost.listUpdates - listAtStart.updates
            listChanges = cost.listChanges - listAtStart.changes
            sizingSeconds = cost.sizingSeconds - cellsAtStart.sizing
            sizings = cost.sizings - cellsAtStart.sizings
            configureSeconds = cost.configureSeconds - cellsAtStart.configure
            configures = cost.configures - cellsAtStart.configures
            layoutSeconds = cost.layoutSeconds - cellsAtStart.layout
            longestLayoutSeconds = cost.longestLayoutSeconds
            answerLayoutsBuilt = cost.answerLayoutsBuiltWhileShowing - answerLayoutsAtStart
            mostSizingsOfOneRow = cost.mostSizingsOfOneRow
            mostRowsBuiltForOlder = cost.mostRowsBuiltForOlder
        }
    }

    @MainActor
    private static var jumpButtonsSoFar: Int {
        MainWork.shared.totals.notes[MainWork.jumpButtonBuilt, default: 0]
    }

    @MainActor
    private static var chatPartsSoFar: Int {
        MainWork.shared.totals.notes["chat-part", default: 0]
    }

    @MainActor
    private static var chatViewsSoFar: Int {
        MainWork.shared.totals.notes["chat-view", default: 0]
    }

    var json: [String: Any] {
        let per = { (seconds: Double) in wallSeconds > 0 ? ((seconds * 1000 / wallSeconds) * 10).rounded() / 10 : 0 }
        var counted: [String: Any] = [
            "mainCpuMsPerS": per(mainSeconds),
            "processCpuMsPerS": per(processSeconds),
            "wallSeconds": (wallSeconds * 1000).rounded() / 1000,
            "cellSizingMsPerS": per(sizingSeconds),
            "cellSizings": sizings,
            "cellConfigureMsPerS": per(configureSeconds),
            "cellConfigures": configures,
            "answerLayoutsBuiltWhileShowing": answerLayoutsBuilt,
            "mostSizingsOfOneRow": mostSizingsOfOneRow,
            "jumpButtonsBuilt": jumpButtonsBuilt,
            "cellLayoutMsPerS": per(layoutSeconds),
            "pageBuilds": pageBuilds,
            "chatViewBuilds": chatViewBuilds,
            "chatPartBuilds": chatPartBuilds,
            "listUpdates": listUpdates,
            "listChanges": listChanges,
            "cellLongestLayoutMs": (longestLayoutSeconds * 1000 * 10).rounded() / 10,
        ]
        if let coveredPageBuilds { counted["coveredPageBuilds"] = coveredPageBuilds }
        if !coveredPagesRebuilt.isEmpty { counted["coveredPagesRebuilt"] = coveredPagesRebuilt }
        if let mostRowsBuiltForOlder { counted["mostRowsBuiltForOlder"] = mostRowsBuiltForOlder }
        return counted
    }
}

struct ScrollReport {
    var up = FrameLog()
    var down = FrameLog()
    var cpu = CPUSpan()
    var reachedTop = false
    var reachedBottom = false
    var contentHeight: CGFloat = 0
    var problem: String?
    var opening: FrameLog?
    var feed: FeedCost?

    func json(load: String) -> [String: Any] {
        var all = FrameLog()
        for log in [up, down] {
            all.frames += log.frames
            all.seconds += log.seconds
            all.hitches += log.hitches
            all.hitchSeconds += log.hitchSeconds
            all.worst = max(all.worst, log.worst)
            all.durations += log.durations
            all.late += log.late
        }
        var object: [String: Any] = [
            "load": load,
            "up": up.json,
            "down": down.json,
            "all": all.json,
            "reachedTop": reachedTop,
            "reachedBottom": reachedBottom,
            "contentHeight": Int(contentHeight),
            "cpu": cpu.json,
        ]
        if let problem { object["problem"] = problem }
        if let feed { object["feed"] = feed.json }
        if let opening { object["opening"] = opening.json }
        return object
    }
}

@MainActor
final class ScrollDriver: NSObject {
    private let speed: CGFloat
    private let inSheet: Bool
    private var link: CADisplayLink?
    private weak var scrollView: UIScrollView?
    private var pace = FramePace()
    private var goingUp = true
    private var workSeen = MainWorkTotals()
    private var report = ScrollReport()
    private var finish: CheckedContinuation<ScrollReport, Never>?
    private var started: CFTimeInterval = 0
    private static let limitSeconds: CFTimeInterval = 60
    static let minimumSeconds = max(6, UserDefaults.standard.double(forKey: ScrollBench.secondsKey))

    init(speed: CGFloat, inSheet: Bool = false) {
        self.speed = speed
        self.inSheet = inSheet
    }

    func run() async -> ScrollReport {
        guard let scrollView = Self.largestScrollView(inSheet: inSheet) else {
            report.problem = "no scroll view"
            return report
        }
        self.scrollView = scrollView
        return await withCheckedContinuation { continuation in
            finish = continuation
            started = CACurrentMediaTime()
            workSeen = MainWork.shared.reading()
            report.cpu.start()
            if inSheet { CoveringScroll.shared.began(ScrollBench.argument) }
            ScrollBench.markStarted()
            scrollView.delegate?.scrollViewWillBeginDragging?(scrollView)
            let link = CADisplayLink(target: self, selector: #selector(tick(_:)))
            link.add(to: .main, forMode: .common)
            self.link = link
        }
    }

    @objc private func tick(_ link: CADisplayLink) {
        guard let scrollView else { return stop(problem: "scroll view went away") }
        let now = link.timestamp
        guard let frame = pace.tick(shown: now, due: link.targetTimestamp) else { return }
        let delta = frame.interval
        let done = MainWork.shared.reading()
        let work = done.since(workSeen)
        workSeen = done
        if goingUp { report.up.add(delta, expected: frame.promised, work: work) } else { report.down.add(delta, expected: frame.promised, work: work) }
        let top = -scrollView.adjustedContentInset.top
        let bottom = max(top, scrollView.contentSize.height - scrollView.bounds.height + scrollView.adjustedContentInset.bottom)
        let step = speed * CGFloat(delta)
        var offset = scrollView.contentOffset
        if goingUp {
            offset.y = max(top, offset.y - step)
            if offset.y <= top {
                report.reachedTop = true
                goingUp = false
                if inSheet {
                    CoveringScroll.shared.ended(ScrollBench.argument)
                    CoveringScroll.shared.began(ScrollBench.argument)
                }
            }
        } else {
            offset.y = min(bottom, offset.y + step)
            if offset.y >= bottom {
                report.reachedBottom = true
                if now - started >= Self.minimumSeconds {
                    scrollView.setContentOffset(offset, animated: false)
                    return stop(problem: nil)
                }
                goingUp = true
            }
        }
        scrollView.setContentOffset(offset, animated: false)
        if now - started > Self.limitSeconds { stop(problem: "did not finish in \(Int(Self.limitSeconds)) s") }
    }

    private func stop(problem: String?) {
        report.cpu.stop()
        CoveringScroll.shared.ended(ScrollBench.argument)
        if let scrollView { scrollView.delegate?.scrollViewDidEndDragging?(scrollView, willDecelerate: false) }
        link?.invalidate()
        link = nil
        report.problem = problem
        report.contentHeight = scrollView?.contentSize.height ?? 0
        finish?.resume(returning: report)
        finish = nil
    }

    static func largestScrollView(inSheet: Bool) -> UIScrollView? {
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
        let roots: [UIView] = inSheet
            ? windows.compactMap { topPresented(from: $0.rootViewController)?.view }
            : windows
        var best: UIScrollView?
        for root in roots {
            for view in descendants(of: root) {
                guard let scroll = view as? UIScrollView, !(scroll is UITextView) else { continue }
                if scroll.contentSize.height > (best?.contentSize.height ?? 0) { best = scroll }
            }
        }
        return best
    }

    private static func topPresented(from controller: UIViewController?) -> UIViewController? {
        guard let presented = controller?.presentedViewController else { return nil }
        return topPresented(from: presented) ?? presented
    }

    private static func descendants(of view: UIView) -> [UIView] {
        view.subviews + view.subviews.flatMap(descendants)
    }
}

@MainActor
final class IdleDriver: NSObject {
    private let seconds: CFTimeInterval
    private var link: CADisplayLink?
    private var pace = FramePace()
    private var started: CFTimeInterval?
    private var workSeen = MainWorkTotals()
    private var report = ScrollReport()
    private var finish: CheckedContinuation<ScrollReport, Never>?

    init(seconds: CFTimeInterval) {
        self.seconds = seconds
    }

    func run() async -> ScrollReport {
        await withCheckedContinuation { continuation in
            finish = continuation
            report.cpu.start()
            ScrollBench.markStarted()
            let link = CADisplayLink(target: self, selector: #selector(tick(_:)))
            link.add(to: .main, forMode: .common)
            self.link = link
        }
    }

    @objc private func tick(_ link: CADisplayLink) {
        let now = link.timestamp
        if started == nil { started = now }
        let done = MainWork.shared.reading()
        if let frame = pace.tick(shown: now, due: link.targetTimestamp) {
            report.up.add(frame.interval, expected: frame.promised, work: done.since(workSeen))
        }
        workSeen = done
        guard let started, now - started >= seconds else { return }
        report.cpu.stop()
        link.invalidate()
        self.link = nil
        report.reachedTop = true
        report.reachedBottom = true
        finish?.resume(returning: report)
        finish = nil
    }
}
#endif
