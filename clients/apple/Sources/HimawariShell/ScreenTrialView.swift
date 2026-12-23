#if os(iOS) && canImport(ScreenCaptureKit)
import HimawariCore
import HimawariDesign
import SwiftUI

@available(iOS 27.0, *)
struct ScreenTrialEntry: ViewModifier {
    @State private var model: ScreenTrialModel
    @State private var open = true

    init(api: DeviceAPI) {
        _model = State(initialValue: ScreenTrialModel(api: api))
    }

    func body(content: Content) -> some View {
        content
            .safeAreaInset(edge: .top, spacing: 0) {
                Button { open = true } label: {
                    Text(model.phase == .recording ? "录屏试验：正在录" : "录屏试验")
                        .font(.footnote)
                        .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.minTapTarget)
                }
                .buttonStyle(.bordered)
                .padding(.horizontal)
            }
            .sheet(isPresented: $open) { ScreenTrialPage(model: model, close: { open = false }) }
    }
}

@available(iOS 27.0, *)
struct ScreenTrialPage: View {
    let model: ScreenTrialModel
    let close: () -> Void

    var body: some View {
        NavigationStack {
            List {
                steps
                action
                if let ledger = model.ledger { ScreenTrialResult(ledger: ledger, recording: model.phase == .recording) }
            }
            .navigationTitle("录屏试验")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("去聊天", action: close) }
            }
        }
    }

    private var steps: some View {
        Section {
            Text("1. 点“开始录”，在系统弹出的页面里选整个屏幕。")
            Text("2. 去用别的 App，正常用 10 分钟。避开聊天和密码页。")
            Text("3. 满 10 分钟自动停，会来通知。回来把这一页截图发到聊天里。")
        } footer: {
            Text("每秒取一张图发到你自己的服务器，服务器核对完整就丢掉，不保存，也不给模型看。")
                .foregroundStyle(Color.hmMuted)
        }
    }

    private var action: some View {
        Section {
            switch model.phase {
            case .ready, .finished:
                Button(model.phase == .ready ? "开始录" : "再录一次") { Task { await model.choose() } }
            case .choosing:
                Text("等你在系统页面里选")
            case .recording:
                Button("停下", role: .destructive) { Task { await model.stopByOwner() } }
                    .foregroundStyle(Color.hmDanger)
            }
            if let problem = model.problem { Text("没录成：\(problem)") }
        }
    }
}

struct ScreenTrialResult: View {
    let ledger: ScreenTrialLedger
    let recording: Bool

    var body: some View {
        Section {
            if !recording { verdict }
            row("录了多久", Self.length(ledger.seconds))
            row("最长一次停顿", Self.precise(ledger.longestGap))
            row("超过 3 秒的停顿", "\(ledger.pauses) 次")
            row("发了几张", "\(ledger.sent)，画面有变化的 \(ledger.changedFrames)")
            row("没到服务器", "\(ledger.lost) 张")
            row("超过 1 秒才到", "\(ledger.late) 张")
            row("一半的图多久到", ledger.arrival(percentile: 50).map(Self.precise) ?? "还没有")
            row("最慢的一张", ledger.arrival(percentile: 100).map(Self.precise) ?? "还没有")
            row("每张多大", "\(ledger.width) × \(ledger.height)，\(ledger.averageBytes / 1024) KB")
            if let half = ledger.reading(percentile: 50), let slowest = ledger.reading(percentile: 100) {
                row("手机上认一张图的字", "一半在 \(Self.precise(half)) 内，最慢 \(Self.precise(slowest))，共 \(ledger.readings.count) 张")
            }
            if ledger.readingFailures > 0 { row("认字没成", "\(ledger.readingFailures) 张") }
            if let free = ledger.lowestFreeMemory { row("内存最少还剩", "\(free) MB") }
            if let ending = ledger.ending { row("怎么停的", Self.name(ending)) }
            if let detail = ledger.endingDetail { Text(detail).font(.footnote) }
            ForEach(ledger.lostReasons.sorted { $0.key < $1.key }, id: \.key) { reason, count in
                row(reason, "\(count) 张")
            }
        } header: {
            Text(recording ? "到现在" : "结果").foregroundStyle(Color.hmMuted)
        }
    }

    @ViewBuilder private var verdict: some View {
        switch ledger.verdict {
        case .passed:
            Text("合格").font(.headline)
        case let .failed(shortfalls):
            Text("不合格").font(.headline)
            ForEach(Array(shortfalls.enumerated()), id: \.offset) { _, shortfall in
                Text(Self.explain(shortfall))
            }
        }
    }

    private func row(_ name: String, _ value: String) -> some View {
        LabeledContent(name, value: value)
    }

    private static func length(_ seconds: TimeInterval) -> String {
        "\(Int(seconds) / 60) 分 \(Int(seconds) % 60) 秒"
    }

    private static func precise(_ seconds: TimeInterval) -> String {
        "\(seconds.formatted(.number.precision(.fractionLength(2)))) 秒"
    }

    private static func name(_ ending: ScreenTrialLedger.Ending) -> String {
        switch ending {
        case .finished: "录满 10 分钟"
        case .stoppedByOwner: "你停的"
        case .stoppedBySystem: "系统停的"
        case .neverClosed: "App 被系统关掉了"
        }
    }

    private static func explain(_ shortfall: ScreenTrialLedger.Shortfall) -> String {
        switch shortfall {
        case let .tooShort(seconds): "只录了 \(length(seconds))，要满 10 分钟"
        case let .paused(seconds): "中间停过 \(precise(seconds))，最多只许 3 秒"
        case let .lost(count): count == 0 ? "一张图都没取到" : "有 \(count) 张没到服务器"
        case let .late(count): "有 \(count) 张超过 1 秒才到"
        }
    }
}
#endif
