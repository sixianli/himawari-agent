import HimawariCore
import HimawariDesign
import SwiftUI

public struct ProcessRowView: View {
    let line: ProcessLine
    let failed: Bool
    let since: Date?
    let openSteps: (() -> Void)?
    @State private var showingSteps = false
    @Environment(\.processStepsOpenAfter) private var openAfter
    @Environment(\.processOffline) private var offline

    public init(line: ProcessLine, failed: Bool, since: Date? = nil, openSteps: (() -> Void)? = nil) {
        self.line = line
        self.failed = failed
        self.since = since
        self.openSteps = openSteps
    }

    public var body: some View {
        content
            .onChange(of: line) { old, new in
                Self.reportHaptic(from: old, to: new, failed: failed)
            }
            .task {
                guard let openAfter else { return }
                try? await Task.sleep(for: .seconds(openAfter))
                showingSteps = true
            }
    }

    static func reportHaptic(from old: ProcessLine, to new: ProcessLine, failed: Bool) {
        switch (old, new) {
        case (.waiting, .waiting):
            break
        case (_, .waiting):
            Haptics.shared.report(.approvalNeeded, ownerViewingThisPage: true)
        case (.finished, .finished), (.stopped, .stopped), (.failed, .failed), (.unconfirmed, .unconfirmed):
            break
        case let (_, .finished(_, seconds)):
            Haptics.shared.report(failed ? .taskFailed : .longTaskFinished, ownerViewingThisPage: true, waitedSeconds: TimeInterval(seconds))
        case let (_, .failed(_, seconds, _)):
            Haptics.shared.report(.taskFailed, ownerViewingThisPage: true, waitedSeconds: TimeInterval(seconds))
        case (_, .unconfirmed):
            Haptics.shared.report(.taskFailed, ownerViewingThisPage: true)
        default:
            break
        }
    }

    @ViewBuilder
    private var content: some View {
        if offline, line.isInProgress {
            ProcessLineLabel(icon: .alertCircle, text: L.text("process.offline"), tint: .hmMuted, shimmering: false)
        } else if case let .working(current, nil) = line, current.phase != .failed, current.phase != .unavailable, let name = current.writingFile {
            WritingFileCard(step: current, name: name, since: since)
        } else if line.isInProgress, let openSteps {
            Button(action: openSteps) {
                lineContent.contentShape(Rectangle())
            }
            .buttonStyle(.pressable)
            .accessibilityHint(Text(L.text("process.expand")))
            .accessibilityIdentifier("chat.process.inProgress")
        } else {
            lineContent
        }
    }

    @ViewBuilder
    private var lineContent: some View {
        switch line {
        case .preparing:
            ProcessLineLabel(icon: .working, text: L.text("process.preparing"), tint: .hmMuted, shimmering: true, breathing: true, since: since)
        case .thinking:
            ProcessLineLabel(icon: .thinking, text: L.text("process.thinking"), tint: .hmMuted, shimmering: true, spinning: true, since: since)
        case .answering:
            ProcessLineLabel(icon: .pencil, text: L.text("process.answering"), tint: .hmMuted, shimmering: true, breathing: true, since: since)
        case let .working(current, setback):
            VStack(alignment: .leading, spacing: 12) {
                if let setback {
                    ProcessLineLabel(icon: .alertCircle, text: setback.title, tint: .hmMuted, shimmering: false)
                }
                if current.phase == .failed || current.phase == .unavailable {
                    ProcessLineLabel(icon: .alertCircle, text: current.title, tint: .hmMuted, shimmering: false)
                } else if current.phase == .unrecognized {
                    ProcessLineLabel(icon: .point, text: current.title, tint: .hmMuted, shimmering: false, since: since)
                } else {
                    ProcessLineLabel(icon: Self.icon(current.icon), text: current.title, tint: .hmMuted, shimmering: true, breathing: true, since: since, writtenBytes: current.writtenBytes)
                }
            }
            .animation(.easeInOut(duration: 0.25), value: current.id)
        case let .waiting(step):
            ProcessLineLabel(icon: .handStop, text: step.title.isEmpty ? L.text("process.waiting") : step.title, tint: .hmText, shimmering: false)
        case let .finished(steps, _):
            summary(icon: .check, text: L.format("process.didThings", steps.count), steps: steps)
        case let .stopped(steps, _):
            summary(icon: .stop, text: L.text("process.stopped"), steps: steps)
        case let .failed(steps, _, failure):
            summary(icon: .alertCircle, text: Self.failedText(failure), steps: steps, refusal: failure?.refusal)
        case let .unconfirmed(steps):
            summary(icon: .alertCircle, text: L.text(steps.isEmpty ? "process.unconfirmed" : "process.unconfirmedWithSteps"), steps: steps)
        }
    }

    private func summary(icon: IconName, text: String, steps: [ProcessStep], refusal: RunFailure.Refusal? = nil) -> some View {
        let opens = !steps.isEmpty || refusal != nil
        return Button {
            showingSteps = true
        } label: {
            HStack(spacing: DesignTokens.ProcessRow.gap) {
                Icon(icon, size: DesignTokens.IconSize.processRow)
                Text(text)
                    .hmType(ProcessRowText.type)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if opens {
                    Icon(.chevronRight, size: DesignTokens.IconSize.chevron)
                }
            }
            .foregroundStyle(Color.hmMuted)
            .contentShape(Rectangle())
        }
        .buttonStyle(.pressable)
        .disabled(!opens)
        .accessibilityHint(Text(L.text(steps.isEmpty ? "process.refusal.open" : "process.expand")))
        .sheet(isPresented: $showingSteps) {
            ProcessStepsSheet(steps: steps, refusal: refusal) { showingSteps = false }
                .onAppear { Haptics.shared.report(.sheetSettled) }
                .presentationDetents([.medium, .large])
                .presentationCornerRadius(DesignTokens.Radius.sheetTop)
                .presentationBackground(Color.hmBackground)
        }
    }

    static let failureCodes: Set<String> = [
        "PI_MODEL_RATE_LIMITED", "PI_MODEL_AUTH_FAILED", "PI_MODEL_KEY_REJECTED", "PI_MODEL_REFUSED", "PI_MODEL_GONE",
        "PI_MODEL_UNAVAILABLE", "PI_MODEL_QUOTA_EXCEEDED",
        "PI_CONTEXT_WINDOW_EXHAUSTED", "PI_MODEL_ERROR", "PI_TOOL_LOOP_DETECTED", "PI_FINAL_ANSWER_EMPTY",
        "PI_FINAL_ANSWER_INCOMPLETE",
    ]

    static func failedText(_ failure: RunFailure?) -> String {
        guard let failure else { return L.text("process.failed") }
        let code = failureCodes.contains(failure.code) ? failure.code : "OTHER"
        let reason = failure.refusal.map { refusedText($0) } ?? L.text("process.failure.\(code)")
        return L.format(failure.retried ? "process.failedRetried" : "process.failedBecause", reason)
    }

    static func refusedText(_ refusal: RunFailure.Refusal) -> String {
        let reason = refusedReason(refusal)
        return refusal.defaultAlsoRefused ? L.format("process.refusal.defaultAlso", reason) : reason
    }

    private static func refusedReason(_ refusal: RunFailure.Refusal) -> String {
        switch refusal.reason {
        case .keyRejected: L.format("process.refusal.keyRejected", refusal.provider)
        case .quotaExceeded: L.format("process.refusal.quotaExceeded", refusal.provider)
        case .refused: L.format("process.refusal.refused", refusal.provider)
        case .gone: L.format("process.refusal.gone", refusal.provider)
        }
    }

    static func icon(_ icon: ProcessIcon) -> IconName {
        icon == .bulb ? .thinking : IconName(rawValue: icon.rawValue) ?? .point
    }
}

struct ProcessStepsSheet: View {
    let steps: [ProcessStep]
    var refusal: RunFailure.Refusal? = nil
    let close: () -> Void

    var body: some View {
        NavigationStack {
            List {
                if let refusal {
                    if let link = refusal.link {
                        Link(L.text("process.refusal.fix"), destination: link)
                            .listRowBackground(Color.hmSurface)
                            .accessibilityIdentifier("chat.process.fix")
                    } else if refusal.reason == .quotaExceeded {
                        Text(L.format("process.refusal.topUp", refusal.provider))
                            .foregroundStyle(Color.hmText)
                            .listRowBackground(Color.hmSurface)
                            .accessibilityIdentifier("chat.process.topUp")
                    }
                    if !refusal.detail.isEmpty {
                        Section {
                            Text(refusal.detail)
                                .foregroundStyle(Color.hmText)
                                .textSelection(.enabled)
                                .listRowBackground(Color.hmSurface)
                                .accessibilityIdentifier("chat.process.providerWords")
                        } header: {
                            Text(L.text("process.refusal.words")).foregroundStyle(Color.hmText)
                        }
                    }
                }
                ForEach(steps) { step in
                    Label {
                        Text(step.title)
                            .foregroundStyle(Color.hmText)
                    } icon: {
                        Icon(
                            step.phase == .failed || step.phase == .unavailable ? .alertCircle : step.phase == .unrecognized ? .point : ProcessRowView.icon(step.icon),
                            size: DesignTokens.IconSize.listRow
                        )
                        .foregroundStyle(Color.hmText)
                    }
                    .listRowBackground(Color.hmSurface)
                }
            }
            .backgroundListStyle()
            .scrollContentBackground(.hidden)
            .background(Color.hmBackground)
            .systemSheetBar(Text(L.text(steps.isEmpty ? "process.refusal.title" : "process.sheet.title")), close: close)
        }
    }
}

struct ProcessLineLabel: View {
    let icon: IconName
    let text: String
    let tint: Color
    let shimmering: Bool
    var breathing: Bool = false
    var spinning: Bool = false
    var since: Date? = nil
    var writtenBytes: Int? = nil
    @Environment(\.listClock) private var listClock

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: DesignTokens.ProcessRow.gap) {
            BreathingIcon(icon: icon, tint: tint, breathing: breathing, spinning: spinning)
                .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 6 }
            if since != nil || writtenBytes != nil {
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    words(meta: ProcessProgress.meta(writtenBytes: writtenBytes, since: since, now: listClock ?? context.date))
                }
            } else {
                words(meta: nil)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .id(text)
        .transition(.opacity)
        .accessibilityElement(children: .combine)
    }

    private func words(meta: String?) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            if shimmering {
                ShimmerText(text: text)
            } else {
                Text(text)
                    .hmType(ProcessRowText.type)
                    .foregroundStyle(tint)
            }
            if let meta {
                Text(verbatim: "· \(meta)")
                    .hmType(ProcessRowText.type)
                    .monospacedDigit()
                    .foregroundStyle(Color.hmMuted)
                    .lineLimit(1)
                    .fixedSize()
            }
        }
    }
}

public enum ProcessProgress {
    public static func meta(writtenBytes: Int?, since: Date?, now: Date) -> String? {
        var parts: [String] = []
        if let writtenBytes, writtenBytes > 0 {
            parts.append(L.format("process.written", size(writtenBytes)))
        }
        if let since {
            let seconds = Int(now.timeIntervalSince(since))
            if seconds >= Int(DesignTokens.ProcessRow.elapsedAfterSeconds) { parts.append(clock(seconds)) }
        }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    public static func size(_ bytes: Int) -> String {
        let kilobytes = (bytes + 1023) / 1024
        if kilobytes < 1024 { return "\(kilobytes) KB" }
        let megabytes = Double(bytes) / 1_048_576
        return String(format: "%.1f MB", megabytes)
    }

    public static func clock(_ seconds: Int) -> String {
        let hours = seconds / 3600
        let minutes = seconds % 3600 / 60
        let rest = seconds % 60
        return hours > 0
            ? String(format: "%d:%02d:%02d", hours, minutes, rest)
            : String(format: "%d:%02d", minutes, rest)
    }
}

struct BreathingIcon: View {
    let icon: IconName
    let tint: Color
    let breathing: Bool
    var spinning: Bool = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.stillFrames) private var stillFrames

    var body: some View {
        if breathing || spinning, !reduceMotion, !stillFrames {
            TimelineView(.animation) { context in
                glyph
                    .opacity(breathing ? Self.opacity(at: context.date) : 1)
                    .rotationEffect(spinning ? Self.turn(at: context.date) : .zero)
            }
        } else {
            glyph
        }
    }

    private var glyph: some View {
        Icon(icon, size: DesignTokens.IconSize.processRow)
            .foregroundStyle(tint)
    }

    static func opacity(at date: Date) -> Double {
        let cycle = Double(DesignTokens.ProcessRow.breathSeconds)
        let low = Double(DesignTokens.ProcessRow.breathLowOpacity)
        let phase = date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: cycle) / cycle
        return low + (1 - low) * (0.5 - 0.5 * cos(2 * .pi * phase))
    }

    static func turn(at date: Date) -> Angle {
        let cycle = Double(DesignTokens.ProcessRow.spinSeconds)
        return .degrees(date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: cycle) / cycle * 360)
    }
}

struct ShimmerText: View {
    let text: String
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.stillFrames) private var stillFrames

    var body: some View {
        if reduceMotion || stillFrames {
            label.foregroundStyle(Color.hmMuted)
        } else {
            TimelineView(.animation) { context in
                let cycle = Double(DesignTokens.ProcessRow.shimmerSeconds)
                let progress = context.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: cycle) / cycle
                let center = 1.3 - 2.4 * progress
                label.foregroundStyle(
                    LinearGradient(
                        stops: [
                            .init(color: .hmMuted, location: 0),
                            .init(color: .hmMuted, location: 0.38),
                            .init(color: .hmText, location: 0.5),
                            .init(color: .hmMuted, location: 0.62),
                            .init(color: .hmMuted, location: 1),
                        ],
                        startPoint: UnitPoint(x: center - 1.2, y: 0.5),
                        endPoint: UnitPoint(x: center + 1.2, y: 0.5)
                    )
                )
            }
        }
    }

    private var label: Text {
        Text(text).hmText(DesignTokens.TypeScale.body)
    }
}

extension EnvironmentValues {
    @Entry public var processStepsOpenAfter: Double? = nil
    @Entry public var processOffline: Bool = false
    @Entry public var transcriptScrollsToTopAfter: Double? = nil
    @Entry public var listClock: Date? = nil
}

enum ProcessRowText {
    static let type = TypeToken(size: DesignTokens.ProcessRow.fontSize, weight: 400, lineHeight: nil, face: .system, tracking: 0)
}
