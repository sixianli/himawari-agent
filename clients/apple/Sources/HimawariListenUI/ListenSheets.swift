import HimawariCore
import HimawariDesign
import SwiftUI

struct ListenFactRow: View {
    let icon: IconName
    let label: String
    let value: String

    var body: some View {
        Label {
            VStack(alignment: .leading, spacing: DesignTokens.Size.textGap) {
                Text(label)
                    .font(.footnote)
                    .foregroundStyle(Color.hmMuted)
                Text(value)
                    .font(.body)
                    .foregroundStyle(Color.hmText)
                    .fixedSize(horizontal: false, vertical: true)
            }
        } icon: {
            Icon(icon, size: DesignTokens.IconSize.listRow)
                .foregroundStyle(Color.hmMuted)
        }
    }
}

struct ListenSheetPage<Content: View, Actions: View>: View {
    let title: String
    let close: () -> Void
    @ViewBuilder let content: Content
    @ViewBuilder let actions: Actions

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: DesignTokens.Size.rowGap) {
                    content
                }
                .padding(.horizontal, DesignTokens.Size.sheetPaddingHorizontal)
            }
            .scrollBounceBehavior(.basedOnSize)
            .safeAreaInset(edge: .bottom) {
                VStack(spacing: DesignTokens.Size.textGap) {
                    actions
                }
                .padding(.horizontal, DesignTokens.Size.sheetPaddingHorizontal)
                .padding(.bottom, DesignTokens.Size.sheetPaddingTop)
                .pinnedBar("listen.actions")
            }
            .background(Color.hmBackground)
            .systemSheetBar(Text(title), close: close)
        }
    }
}

struct ListenFacts<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Size.rowGap) {
            content
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(DesignTokens.Size.cardPaddingX)
        .background(Color.hmSurface, in: RoundedRectangle(cornerRadius: DesignTokens.Radius.card, style: .continuous))
    }
}

extension View {
    func listenMainAction() -> some View {
        prominentButton(.bordered)
            .controlSize(.large)
            .buttonSizing(.flexible)
    }

    func listenOtherAction() -> some View {
        prominentButton(.secondary)
            .controlSize(.large)
            .buttonSizing(.flexible)
    }
}

public struct ListenIntroView: View {
    private let starting: Bool
    private let failure: EnrollmentFailure?
    private let onStart: () -> Void
    private let onLater: () -> Void
    private let onOpenSettings: () -> Void

    public init(starting: Bool = false, failure: EnrollmentFailure? = nil, onStart: @escaping () -> Void, onLater: @escaping () -> Void, onOpenSettings: @escaping () -> Void = {}) {
        self.starting = starting
        self.failure = failure
        self.onStart = onStart
        self.onLater = onLater
        self.onOpenSettings = onOpenSettings
    }

    public var body: some View {
        ListenSheetPage(title: L.text("intro.title"), close: onLater) {
            Icon(.earLarge, size: DesignTokens.Size.emptyMark)
                .foregroundStyle(Color.hmText)
                .accessibilityHidden(true)
            Text(L.text("intro.hero"))
                .font(.title2.weight(.semibold))
                .multilineTextAlignment(.center)
                .foregroundStyle(Color.hmText)
                .fixedSize(horizontal: false, vertical: true)
            ListenFacts {
                ListenFactRow(icon: .eye, label: L.text("intro.what.label"), value: L.text("intro.what.value"))
                ListenFactRow(icon: .users, label: L.text("intro.others.label"), value: L.text("intro.others.value"))
                ListenFactRow(icon: .clock, label: L.text("intro.keep.label"), value: L.text("intro.keep.value"))
                ListenFactRow(icon: .point, label: L.text("intro.know.label"), value: L.text("intro.know.value"))
            }
            Text(L.text("intro.note"))
                .font(.footnote)
                .foregroundStyle(Color.hmMuted)
                .frame(maxWidth: .infinity, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
        } actions: {
            if let failure {
                Text(failure.message)
                    .font(.footnote)
                    .foregroundStyle(Color.hmDanger)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("listen.start.failure")
            }
            Button(L.text("intro.start"), action: onStart)
                .listenMainAction()
                .disabled(starting)
            if failure == .microphone {
                Button(L.text("enroll.openSettings"), action: onOpenSettings)
                    .listenOtherAction()
            } else {
                Button(L.text("intro.later"), action: onLater)
                    .listenOtherAction()
            }
        }
    }
}

public struct EnrollmentProgress: Sendable, Equatable {
    public let index: Int
    public let total: Int
    public let prompt: String
    public let levels: [Double]
    public let tooShort: Bool

    public init(index: Int, total: Int, prompt: String, levels: [Double], tooShort: Bool = false) {
        self.index = index
        self.total = total
        self.prompt = prompt
        self.levels = levels
        self.tooShort = tooShort
    }
}

public enum EnrollmentFailure: String, Sendable, Equatable, CaseIterable {
    case microphone
    case speech
    case model
    case interrupted
    case save

    public var message: String { L.text("enroll.failed.\(rawValue)") }
}

public struct VoiceprintEnrollView: View {
    private let progress: EnrollmentProgress
    private let onClose: () -> Void
    private let onLater: () -> Void

    public init(progress: EnrollmentProgress, onClose: @escaping () -> Void, onLater: @escaping () -> Void) {
        self.progress = progress
        self.onClose = onClose
        self.onLater = onLater
    }

    public var body: some View {
        ListenSheetPage(title: L.text("enroll.title"), close: onClose) {
            Text(L.format("enroll.progress", progress.index + 1, progress.total))
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Color.hmMuted)
            Text(progress.prompt)
                .font(.title2.weight(.semibold))
                .multilineTextAlignment(.center)
                .foregroundStyle(Color.hmText)
                .fixedSize(horizontal: false, vertical: true)
            VoiceLevels(levels: progress.levels, color: Color.hmText)
                .frame(height: DesignTokens.Size.voiceLevels)
            Text(L.text(progress.tooShort ? "enroll.tooShort" : "enroll.hint"))
                .font(.subheadline)
                .foregroundStyle(progress.tooShort ? Color.hmText : Color.hmMuted)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            ListenFacts {
                ListenFactRow(icon: .shieldLock, label: L.text("enroll.purpose.label"), value: L.text("enroll.purpose.value"))
                ListenFactRow(icon: .deviceMobile, label: L.text("enroll.where.label"), value: L.text("enroll.where.value"))
                ListenFactRow(icon: .trash, label: L.text("enroll.delete.label"), value: L.text("enroll.delete.value"))
            }
        } actions: {
            Button(L.text("enroll.later"), action: onLater)
                .listenOtherAction()
        }
    }
}

public struct VoiceprintEnrollStatusView: View {
    public enum Status: Equatable {
        case preparing
        case failed(EnrollmentFailure)
    }

    private let status: Status
    private let onClose: () -> Void
    private let onRetry: () -> Void
    private let onOpenSettings: () -> Void

    public init(status: Status, onClose: @escaping () -> Void, onRetry: @escaping () -> Void, onOpenSettings: @escaping () -> Void) {
        self.status = status
        self.onClose = onClose
        self.onRetry = onRetry
        self.onOpenSettings = onOpenSettings
    }

    public var body: some View {
        NavigationStack {
            Group {
                switch status {
                case .preparing:
                    ProgressView(L.text("enroll.preparing"))
                        .controlSize(.large)
                case let .failed(failure):
                    ContentUnavailableView {
                        Label(wholeTitle: L.text("enroll.failed.title"), systemImage: "exclamationmark.triangle")
                    } description: {
                        Text(failure.message)
                            .foregroundStyle(Color.hmMuted)
                    } actions: {
                        Button(L.text("enroll.retry"), action: onRetry)
                            .prominentButton(.bordered).controlSize(.large)
                        if failure == .microphone {
                            Button(L.text("enroll.openSettings"), action: onOpenSettings)
                                .prominentButton(.secondary).controlSize(.large)
                        }
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color.hmBackground)
            .systemSheetBar(Text(L.text("enroll.title")), close: onClose)
        }
    }
}

public struct VoiceLevels: View {
    private let levels: [Double]
    private let color: Color

    public static let resting: [Double] = [33, 38, 35, 24, 28, 19, 44, 13, 50, 17, 39, 20, 29, 30, 35, 43, 28, 43, 16, 29, 11, 43, 21, 46, 30, 35, 28, 21, 35, 23, 48].map { $0 / 56 }

    public init(levels: [Double], color: Color) {
        self.levels = levels
        self.color = color
    }

    public var body: some View {
        HStack(spacing: DesignTokens.Size.voiceBar) {
            ForEach(Array(levels.enumerated()), id: \.offset) { _, level in
                RoundedRectangle(cornerRadius: DesignTokens.Radius.voiceBar, style: .continuous)
                    .fill(color)
                    .frame(width: DesignTokens.Size.voiceBar, height: max(DesignTokens.Size.voiceBarMin, min(1, level) * DesignTokens.Size.voiceLevels))
            }
        }
        .frame(maxWidth: .infinity)
        .accessibilityHidden(true)
    }
}
