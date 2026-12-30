import HimawariCore
import HimawariDesign
import SwiftUI

public struct ProcessRowView: View {
    let line: ProcessLine
    var step: ProcessStep?
    var stoppedAt: String?
    var hasSteps = false
    var refusal: RunFailure.Refusal?
    var inset: CGFloat = 0
    let openSteps: (() -> Void)?
    let showResult: (() -> Void)?
    @Environment(\.processStepsOpenAfter) private var openAfter
    @Environment(\.processOffline) private var offline

    init(line: ProcessLine, step: ProcessStep?, stoppedAt: String? = nil, hasSteps: Bool = false, refusal: RunFailure.Refusal? = nil, inset: CGFloat = 0, openSteps: (() -> Void)? = nil, showResult: (() -> Void)? = nil) {
        self.line = line
        self.step = step
        self.stoppedAt = stoppedAt
        self.hasSteps = hasSteps
        self.refusal = refusal
        self.inset = inset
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
            ProcessLineLabel(icon: .alertCircle, text: L.text("process.offline"))
                .padding(.horizontal, inset)
        } else if case let .working(doing) = line, doing.activity == .step, let step, let name = step.writingFile {
            WritingFileCard(step: step, name: name, since: doing.startedAt)
        } else if let tap {
            Button(action: tap) {
                label
                    .padding(.horizontal, inset)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.pressable)
            .accessibilityHint(Text(L.text(hint)))
            .accessibilityIdentifier(line.isUnderWay ? "chat.process.inProgress" : "chat.process.ended")
        } else {
            label
                .padding(.horizontal, inset)
        }
    }

    @ViewBuilder
    private var label: some View {
        switch line {
        case .queued:
            ProcessLineLabel(icon: .working, text: L.text("process.queued"))
        case let .working(doing):
            ProcessLineLabel(
                icon: Self.icon(of: doing),
                text: Self.text(of: doing),
                motion: Self.motion(of: doing),
                since: Self.since(doing),
                writtenBytes: doing.activity == .step ? step?.writtenBytes : nil
            )
        case .waiting:
            ProcessLineLabel(icon: .handStop, text: L.text("process.waiting"), tint: .hmText)
        case let .failed(failure):
            ProcessLineLabel(icon: .alertCircle, text: Self.failedText(failure, hasSteps: hasSteps, refusal: refusal), opens: tap != nil)
        case .stopped:
            ProcessLineLabel(icon: .stop, text: stoppedAt.map { L.format("process.stoppedAt", $0) } ?? L.text("process.stopped"), opens: tap != nil)
        case .done:
            ProcessLineLabel(icon: .check, text: L.text("process.done"), opens: tap != nil)
        }
    }

    static func text(of doing: ProcessLine.Doing) -> String? {
        guard let text = doing.text, !text.isEmpty else { return nil }
        return doing.again ? L.format("process.again", text) : text
    }

    static func icon(of doing: ProcessLine.Doing) -> IconName {
        if doing.activity == .stalled { return .alertCircle }
        return tellsThought(doing) ? .thinking : icon(ProcessIcon.chosen(doing.icon))
    }

    static func motion(of doing: ProcessLine.Doing) -> ProcessLineLabel.Motion {
        if doing.activity == .stalled { return .still }
        return tellsThought(doing) ? .spinning : .breathing
    }

    static func since(_ doing: ProcessLine.Doing) -> Date? {
        switch doing.activity {
        case .step, .stalled: doing.startedAt
        case .thinking: tellsThought(doing) ? doing.startedAt : nil
        case .preparing, .answering: nil
        }
    }

    private static func tellsThought(_ doing: ProcessLine.Doing) -> Bool {
        doing.activity == .thinking && doing.icon.isEmpty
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
    enum Motion {
        case still, breathing, spinning
    }

    let icon: IconName
    let text: String?
    var tint: Color = .hmMuted
    var motion = Motion.still
    var since: Date?
    var writtenBytes: Int?
    var opens = false
    var cutsMiddle = false
    @Environment(\.listClock) private var listClock
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: DesignTokens.ProcessRow.gap) {
            if let text {
                BreathingIcon(icon: icon, tint: tint, motion: motion)
                    .modifier(RisenToTheWords())
                timed(text)
                if opens {
                    Icon(.chevronRight, share: 1, of: ProcessRowText.type)
                        .foregroundStyle(Color.hmMuted)
                        .modifier(RisenToTheWords())
                }
            } else {
                WaitingDots()
                    .modifier(RisenToTheWords())
                Text(verbatim: " ")
                    .hmType(ProcessRowText.type)
            }
        }
        .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.minTapTarget, alignment: .leading)
        .id(text)
        .transition(.opacity)
        .accessibilityElement(children: text == nil ? .ignore : .combine)
        .accessibilityLabel(Text(L.text("process.working")), isEnabled: text == nil)
    }

    @ViewBuilder
    private func timed(_ text: String) -> some View {
        if since != nil || writtenBytes != nil {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                words(text, ending: ProcessProgress.ending(ProcessProgress.meta(writtenBytes: writtenBytes, since: since, now: listClock ?? context.date)))
            }
        } else {
            words(text, ending: "")
        }
    }

    private func words(_ text: String, ending: String) -> some View {
        (Text(text.placeOnOneLine).foregroundStyle(tint) + Text(verbatim: ending).monospacedDigit().foregroundStyle(Color.hmMuted))
            .hmType(ProcessRowText.type)
            .lineLimit(cutsMiddle && !textSize.isAccessibilitySize ? 1 : nil)
            .truncationMode(.middle)
            .multilineTextAlignment(.leading)
    }
}

private struct RisenToTheWords: ViewModifier {
    @ScaledMetric private var rise: CGFloat

    init() {
        let type = ProcessRowText.type
        _rise = ScaledMetric(wrappedValue: type.size * DesignTokens.ProcessRow.iconRiseShare, relativeTo: type.textStyle ?? .body)
    }

    func body(content: Content) -> some View {
        content.alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + rise }
    }
}

struct WaitingDots: View {
    static let count = 3

    @ScaledMetric private var side: CGFloat
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.stillFrames) private var stillFrames

    init() {
        let type = ProcessRowText.type
        _side = ScaledMetric(wrappedValue: type.size * DesignTokens.ProcessRow.iconShare, relativeTo: type.textStyle ?? .body)
    }

    var body: some View {
        if reduceMotion || stillFrames {
            dots { _ in 1 }
        } else {
            TimelineView(.looping) { context in
                dots { index in
                    let lag = Double(index) * Double(DesignTokens.ProcessRow.dotLagSeconds)
                    return BreathingIcon.opacity(at: context.date.addingTimeInterval(-lag))
                }
            }
        }
    }

    private func dots(opacity: @escaping (Int) -> Double) -> some View {
        HStack(spacing: side * DesignTokens.ProcessRow.dotGapShare) {
            ForEach(0 ..< Self.count, id: \.self) { index in
                Circle()
                    .fill(Color.hmMuted)
                    .frame(width: side * DesignTokens.ProcessRow.dotShare, height: side * DesignTokens.ProcessRow.dotShare)
                    .opacity(opacity(index))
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
    var motion = ProcessLineLabel.Motion.breathing
    var size: CGFloat?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.stillFrames) private var stillFrames

    var body: some View {
        if motion != .still, !reduceMotion, !stillFrames {
            TimelineView(.looping) { context in
                glyph
                    .opacity(motion == .breathing ? Self.opacity(at: context.date) : 1)
                    .rotationEffect(motion == .spinning ? Self.turn(at: context.date) : .zero)
            }
        } else {
            glyph
        }
    }

    private var glyph: some View {
        (size.map { Icon(icon, size: $0) } ?? Icon(icon, share: DesignTokens.ProcessRow.iconShare, of: ProcessRowText.type))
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

extension EnvironmentValues {
    @Entry public var processStepsOpenAfter: Double? = nil
    @Entry public var processOffline: Bool = false
    @Entry public var transcriptScrollsToTopAfter: Double? = nil
    @Entry public var listClock: Date? = nil
}

enum ProcessRowText {
    #if os(macOS)
    static let type = DesignTokens.TypeScale.secondary
    #else
    static let type = DesignTokens.TypeScale.caption
    #endif
}
