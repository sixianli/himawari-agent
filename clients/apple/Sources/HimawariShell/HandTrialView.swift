#if os(iOS) && canImport(ScreenCaptureKit)
import HimawariCore
import HimawariDesign
import SwiftUI

@available(iOS 27.0, *)
struct HandTrialEntry: ViewModifier {
    @State private var model: HandTrialModel
    @State private var open = false
    @AppStorage("hand-trial.put-away") private var putAway = false

    init(api: DeviceAPI) {
        _model = State(initialValue: HandTrialModel(api: api))
    }

    func body(content: Content) -> some View {
        content
            .safeAreaInset(edge: .top, spacing: 0) {
                if !putAway {
                    Button { open = true } label: {
                        Text(model.phase == .running ? "点手机试验：正在试" : "点手机试验")
                            .font(.footnote)
                            .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.minTapTarget)
                    }
                    .buttonStyle(.bordered)
                    .padding(.horizontal)
                }
            }
            .sheet(isPresented: $open) {
                HandTrialPageView(model: model, close: { open = false }, putAway: {
                    open = false
                    putAway = true
                })
            }
    }
}

@available(iOS 27.0, *)
struct HandTrialPageView: View {
    let model: HandTrialModel
    let close: () -> Void
    let putAway: () -> Void

    var body: some View {
        NavigationStack {
            List {
                steps
                action
                if let ledger = model.ledger { HandTrialResult(ledger: ledger, running: model.phase == .running, lostPictures: model.lostPictures) }
                if model.phase != .running {
                    Section {
                        Button("收起顶上那一条", action: putAway)
                    } footer: {
                        Text("试完了就收起来，不再显示。").foregroundStyle(Color.hmMuted)
                    }
                }
            }
            .navigationTitle("点手机试验")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("去聊天", action: close) }
            }
        }
    }

    private var steps: some View {
        Section {
            Text("1. 板子通电。在“设置”的“蓝牙”里连上 Himawari Hand。")
            Text("2. 在“设置”的“辅助功能”“触控”里打开“辅助触控”。连着板子时，屏幕上的圆点就是鼠标。")
            Text("3. 点“开始”，在系统弹窗里选最下面的 Share Entire Screen。")
            Text("4. 手机放平，别碰屏幕，约 5 分钟。碰一下就会停。")
            Text("5. 做完会来通知。回来把这一页截图发到聊天里。")
        } footer: {
            Text("只点它自己打开的测试页：在录屏画面里看见鼠标停在方块上才点，看不清就停。图发到你自己的服务器，核对完整就丢掉。你剪贴板里的内容会被测试用的字盖掉。")
                .foregroundStyle(Color.hmMuted)
        }
    }

    private var action: some View {
        Section {
            if model.phase == .running {
                Text(model.doing)
                Button("停下", role: .destructive, action: model.stopByOwner)
                    .foregroundStyle(Color.hmDanger)
            } else {
                Button(model.phase == .ready ? "开始" : "再试一次", action: model.start)
            }
        }
    }
}

struct HandTrialResult: View {
    let ledger: HandTrialLedger
    let running: Bool
    let lostPictures: [Data]

    var body: some View {
        Section {
            if !running { Text(Self.name(ledger.verdict)).font(.headline) }
            row("点中", "\(ledger.hits) / \(ledger.clicks.count) 次", .hits)
            row("超过 4 秒才看到点完的样子", "\(ledger.slow) 次", .speed)
            row("照旧图点", "\(ledger.oldPictures) 次", .oldPictures)
            row("粘贴对了", "\(ledger.samePastes) / \(ledger.pastes.count) 段", .pasting)
        } header: {
            Text(running ? "到现在" : "结果").foregroundStyle(Color.hmMuted)
        }
        Section {
            number("点完到服务器拿到图，一半在", ledger.clicks.compactMap(\.toServer), 50, "秒")
            number("最慢", ledger.clicks.compactMap(\.toServer), 100, "秒")
            number("鼠标走过去，一半在", ledger.clicks.map(\.moving), 50, "秒")
            number("离正中间，一半在", ledger.clicks.compactMap(\.offBy), 50, "点")
            number("离得最远", ledger.clicks.compactMap(\.offBy), 100, "点")
            if let step = ledger.step, let error = ledger.calibrationError {
                LabeledContent("量距离", value: "每步 \(step)，最多差 \(Self.precise(error)) 点")
            }
            LabeledContent("没感觉到的点击", value: "\(ledger.clicks.count { $0.landing == .notFelt }) 次")
            LabeledContent("粘贴没反应", value: "\(ledger.pastes.count { $0 == .nothing }) 段")
            if ledger.picturesWithoutTime > 0 { Text("录屏的图没带拍摄时刻，用的是收到的时刻") }
            if let delay = ledger.longestPictureDelay, let gap = ledger.longestPictureGap {
                LabeledContent("录屏的图", value: "最晚到 \(Self.precise(delay)) 秒，最长隔 \(Self.precise(gap)) 秒")
            }
            if let start = ledger.batteryAtStart, let end = ledger.batteryAtEnd {
                LabeledContent("电量", value: "\(start)% 到 \(end)%")
            }
            if let ending = ledger.ending { LabeledContent("怎么停的", value: Self.name(ending)) }
        } header: {
            Text("细节").foregroundStyle(Color.hmMuted)
        }
        if !running, !lostPictures.isEmpty {
            Section {
                HStack {
                    ForEach(lostPictures, id: \.self) { jpeg in
                        if let picture = UIImage(data: jpeg) {
                            Image(uiImage: picture).resizable().scaledToFit().border(Color.hmMuted)
                        }
                    }
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("没看见鼠标时录到的两张图")
            } header: {
                Text("没看见鼠标时录到的图：左边是移动前，右边是移动后").foregroundStyle(Color.hmMuted)
            }
        }
    }

    private func row(_ name: String, _ value: String, _ line: HandTrialLedger.Line) -> some View {
        LabeledContent(name, value: "\(value)，\(Self.name(ledger.passed(line)))")
    }

    @ViewBuilder private func number(_ name: String, _ values: [Double], _ percentile: Double, _ unit: String) -> some View {
        if let value = HandTrialLedger.percentile(percentile, of: values) {
            LabeledContent(name, value: "\(Self.precise(value)) \(unit)")
        }
    }

    private static func precise(_ value: Double) -> String {
        value.formatted(.number.precision(.fractionLength(2)))
    }

    private static func name(_ passed: Bool?) -> String {
        switch passed {
        case true?: "过"
        case false?: "没过"
        case nil: "没做完"
        }
    }

    private static func name(_ ending: HandTrialLedger.Ending) -> String {
        switch ending {
        case .finished: "全做完了"
        case .stoppedByOwner: "你停的"
        case .ownerTouched: "你碰了屏幕"
        case let .stopped(words): words
        }
    }
}
#endif
