import HimawariCore
import HimawariDesign
import SwiftUI

struct StepRow: View {
    let step: ProcessStep

    var body: some View {
        HStack(spacing: DesignTokens.Size.rowGap) {
            Icon(StepLook.icon(step), size: DesignTokens.IconSize.listRow)
                .foregroundStyle(Color.hmText)
            Text(step.title)
                .hmType(DesignTokens.TypeScale.body)
                .foregroundStyle(Color.hmText)
                .lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(StepLook.took(step))
                .hmType(DesignTokens.TypeScale.caption)
                .foregroundStyle(Color.hmMuted)
                .monospacedDigit()
        }
        .frame(minHeight: DesignTokens.Size.rowMinHeight)
        .accessibilityElement(children: .combine)
    }
}

struct StepPage: View {
    let step: ProcessStep

    var body: some View {
        List {
            Section {
                HStack(alignment: .firstTextBaseline, spacing: DesignTokens.Size.rowGap) {
                    Icon(StepLook.icon(step), size: DesignTokens.IconSize.listRow)
                        .foregroundStyle(Color.hmText)
                    Text(step.title)
                        .hmType(DesignTokens.TypeScale.body)
                        .foregroundStyle(Color.hmText)
                        .textSelection(.enabled)
                }
                Text([L.text(StepLook.status(step)), L.format("tasks.step.took", StepLook.took(step))].joined(separator: " · "))
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(step.phase == .failed ? Color.hmDanger : Color.hmMuted)
            }
            let fields = StepInputField.fields(of: step.input)
            if !fields.isEmpty {
                Section {
                    ForEach(fields) { field in
                        VStack(alignment: .leading, spacing: DesignTokens.Chat.answerBlockGap / 2) {
                            Text(field.key)
                                .hmType(DesignTokens.TypeScale.caption)
                                .foregroundStyle(Color.hmMuted)
                            FoldedText(text: field.value, lines: Int(DesignTokens.Chat.stepFieldLines))
                        }
                    }
                } header: {
                    title("tasks.step.input")
                }
            }
            if let output = step.output {
                Section {
                    FoldedText(text: output, lines: Int(DesignTokens.Chat.stepOutputLines))
                } header: {
                    title(step.phase == .failed ? "tasks.step.failed" : "tasks.step.output")
                }
            }
        }
        .backgroundListStyle()
        .scrollContentBackground(.hidden)
        .background(Color.hmBackground)
        .navigationTitle(step.title)
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
    }

    private func title(_ key: String) -> some View {
        Text(L.text(key))
            .hmType(DesignTokens.TypeScale.caption)
            .foregroundStyle(Color.hmMuted)
    }
}

private struct FoldedText: View {
    let text: String
    let lines: Int
    @State private var open = false
    @State private var shownHeight: CGFloat = 0
    @State private var fullHeight: CGFloat = 0

    var body: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Chat.answerBlockGap / 2) {
            Text(text)
                .hmType(DesignTokens.TypeScale.secondary)
                .foregroundStyle(Color.hmText)
                .textSelection(.enabled)
                .lineLimit(open ? nil : lines)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { shownHeight = $0 }
                .background(alignment: .topLeading) {
                    Text(text)
                        .hmType(DesignTokens.TypeScale.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .hidden()
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { fullHeight = $0 }
                }
            if open || fullHeight > shownHeight + 1 {
                Button(L.text(open ? "tasks.step.less" : "tasks.step.more")) {
                    open.toggle()
                }
            }
        }
    }
}

enum StepLook {
    static func icon(_ step: ProcessStep) -> IconName {
        switch step.phase {
        case .failed, .unavailable: .alertCircle
        case .unrecognized: .point
        default: ProcessRowView.icon(step.icon)
        }
    }

    static func status(_ step: ProcessStep) -> String {
        switch step.phase {
        case .failed, .unavailable: "tasks.step.failed"
        case .started, .updated, .waiting: "tasks.step.running"
        default: "tasks.step.done"
        }
    }

    static func took(_ step: ProcessStep) -> String {
        let seconds = max(0, step.endedAt.timeIntervalSince(step.startedAt))
        return Duration.seconds(seconds).formatted(.units(allowed: [.hours, .minutes, .seconds], width: .narrow, fractionalPart: .show(length: seconds < 10 ? 1 : 0)))
    }
}
