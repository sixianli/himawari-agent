import HimawariCore
import HimawariDesign
import SwiftUI

public struct ProcessRowView: View {
    let line: ProcessLine
    var step: ProcessStep?
    var stoppedAt: String?
    var hasSteps = false
    var refusal: RunFailure.Refusal?
    let openSteps: (() -> Void)?
    let showResult: (() -> Void)?
    @Environment(\.processStepsOpenAfter) private var openAfter
    @Environment(\.processOffline) private var offline

    init(line: ProcessLine, step: ProcessStep?, stoppedAt: String? = nil, hasSteps: Bool = false, refusal: RunFailure.Refusal? = nil, openSteps: (() -> Void)? = nil, showResult: (() -> Void)? = nil) {
        self.line = line
        self.step = step
        self.stoppedAt = stoppedAt
        self.hasSteps = hasSteps
        self.refusal = refusal
        self.openSteps = openSteps
        self.showResult = showResult
    }

    public init(line: ProcessLine) {
        self.init(line: line, step: nil)
    }

    public var body: some View {
        content
            .onChange(of: line) { old, new in
                Self.reportHaptic(from: old, to: new)
            }
            .task {
                guard let openAfter, let openSteps else { return }
                try? await Task.sleep(for: .seconds(openAfter))
                openSteps()
            }
    }

    static func haptic(from old: ProcessLine, to new: ProcessLine) -> HapticEvent? {
        switch (old, new) {
        case (.waiting, .waiting), (.failed, .failed): nil
        case (_, .waiting): .approvalNeeded
        case (_, .failed): .taskFailed
        default: nil
        }
    }

    static func reportHaptic(from old: ProcessLine, to new: ProcessLine) {
        guard let event = haptic(from: old, to: new) else { return }
        Haptics.shared.report(event, ownerViewingThisPage: true)
    }

    private var tap: (() -> Void)? {
        switch line {
        case .working: openSteps
        case .failed: hasSteps || refusal != nil ? openSteps : nil
        case .stopped: hasSteps ? openSteps : nil
        case .done: showResult
        case .queued, .waiting: nil
        }
    }

    private var hint: String {
        if line == .done { return "process.done.hint" }
        return refusal != nil && !hasSteps ? "process.refusal.open" : "process.expand"
    }

    @ViewBuilder
    private var content: some View {
        if offline, line.isMoving {
            ProcessLineLabel(icon: .alertCircle, text: L.text("process.offline"), tint: .hmMuted, shimmering: false)
        } else if case let .working(doing) = line, doing.activity == .step, let step, let name = step.writingFile {
            WritingFileCard(step: step, name: name, since: doing.startedAt)
        } else if let tap {
            Button(action: tap) {
                HStack(spacing: DesignTokens.ProcessRow.gap) {
                    label
                    if !line.isUnderWay {
                        Icon(.chevronRight, size: DesignTokens.IconSize.chevron)
                            .foregroundStyle(Color.hmMuted)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.pressable)
            .accessibilityHint(Text(L.text(hint)))
            .accessibilityIdentifier(line.isUnderWay ? "chat.process.inProgress" : "chat.process.ended")
        } else {
            label
        }
    }

    @ViewBuilder
    private var label: some View {
        switch line {
        case .queued:
            ProcessLineLabel(icon: .working, text: L.text("process.queued"), tint: .hmMuted, shimmering: false)
        case let .working(doing):
            working(doing)
        case .waiting:
            ProcessLineLabel(icon: .handStop, text: L.text("process.waiting"), tint: .hmText, shimmering: false)
        case let .failed(failure):
            ProcessLineLabel(icon: .alertCircle, text: Self.failedText(failure, hasSteps: hasSteps, refusal: refusal), tint: .hmMuted, shimmering: false)
        case .stopped:
            ProcessLineLabel(icon: .stop, text: stoppedAt.map { L.format("process.stoppedAt", $0) } ?? L.text("process.stopped"), tint: .hmMuted, shimmering: false)
        case .done:
            ProcessLineLabel(icon: .check, text: L.text("process.done"), tint: .hmMuted, shimmering: false)
        }
    }

    @ViewBuilder
    private func working(_ doing: ProcessLine.Doing) -> some View {
        switch doing.activity {
        case .preparing:
            ProcessLineLabel(icon: .working, text: L.text("process.preparing"), tint: .hmMuted, shimmering: true, breathing: true, since: doing.startedAt)
        case .thinking:
            ProcessLineLabel(icon: .thinking, text: Self.thinkingText(doing), tint: .hmMuted, shimmering: true, spinning: true, since: doing.startedAt)
        case .answering:
            ProcessLineLabel(icon: .pencil, text: L.text("process.answering"), tint: .hmMuted, shimmering: true, breathing: true, since: doing.startedAt)
        case .step:
            ProcessLineLabel(icon: Self.icon(ProcessIcon.chosen(doing.icon)), text: Self.stepText(doing), tint: .hmMuted, shimmering: true, breathing: true, since: doing.startedAt, writtenBytes: step?.writtenBytes)
        }
    }

    static func thinkingText(_ doing: ProcessLine.Doing) -> String {
        guard let text = doing.text, !text.isEmpty else { return L.text("process.thinking") }
        return text
    }

    static func stepText(_ doing: ProcessLine.Doing) -> String {
        guard let text = doing.text, !text.isEmpty else { return L.text("process.preparing") }
        return doing.again ? L.format("process.again", text) : text
    }

    static let failureCodes: Set<String> = [
        "PI_MODEL_RATE_LIMITED", "PI_MODEL_AUTH_FAILED", "PI_MODEL_KEY_REJECTED", "PI_MODEL_REFUSED", "PI_MODEL_GONE",
        "PI_MODEL_UNAVAILABLE", "PI_MODEL_QUOTA_EXCEEDED", "PI_MODEL_STREAM_CUT", "PI_MODEL_UNREACHABLE",
        "PI_CONTEXT_WINDOW_EXHAUSTED", "PI_MODEL_ERROR", "PI_TOOL_LOOP_DETECTED", "PI_FINAL_ANSWER_EMPTY",
        "PI_FINAL_ANSWER_INCOMPLETE",
    ]

    static func failedText(_ failure: RunFailure, hasSteps: Bool, refusal: RunFailure.Refusal? = nil) -> String {
        if failure.isUnconfirmed { return L.text(hasSteps ? "process.unconfirmedWithSteps" : "process.unconfirmed") }
        let code = failureCodes.contains(failure.reasonCode) ? failure.reasonCode : "OTHER"
        let reason = refusal.map { refusedText($0) } ?? L.text("process.failure.\(code)")
        return L.format(failure.triedAgain ? "process.failedRetried" : "process.failedBecause", reason)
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
                    words(ending: ProcessProgress.ending(ProcessProgress.meta(writtenBytes: writtenBytes, since: since, now: listClock ?? context.date)))
                }
            } else {
                words(ending: "")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .id(text)
        .transition(.opacity)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private func words(ending: String) -> some View {
        if shimmering {
            ShimmerText(text: text.placeOnOneLine, ending: ending)
        } else {
            (Text(text.placeOnOneLine).foregroundStyle(tint) + Text(verbatim: ending).monospacedDigit().foregroundStyle(Color.hmMuted))
                .hmType(ProcessRowText.type)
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

    static func ending(_ meta: String?) -> String {
        meta.map { " · \($0)".replacingOccurrences(of: "· ", with: "·\u{00A0}") } ?? ""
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
            TimelineView(.looping) { context in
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
    var ending = ""
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.stillFrames) private var stillFrames

    var body: some View {
        if reduceMotion || stillFrames {
            label.foregroundStyle(Color.hmMuted)
        } else {
            TimelineView(.looping) { context in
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
            + Text(verbatim: ending).hmText(DesignTokens.TypeScale.body).monospacedDigit().foregroundStyle(Color.hmMuted)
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
