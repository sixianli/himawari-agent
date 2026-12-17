import HimawariCore
import HimawariDesign
import SwiftUI

typealias StepPictureLoader = @Sendable (Int) async -> StepImage

struct StepRow: View {
    let step: ProcessStep
    var picture: StepPictureLoader?

    var body: some View {
        HStack(spacing: DesignTokens.Size.rowGap) {
            Icon(StepLook.icon(step), size: DesignTokens.IconSize.listRow)
                .foregroundStyle(Color.hmText)
            Text(step.title)
                .hmType(DesignTokens.TypeScale.body)
                .foregroundStyle(Color.hmText)
                .lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let sequence = step.imageSequence, let picture {
                StepPicture(sequence: sequence, load: picture, title: step.title, thumbnail: true)
            }
            Text(StepLook.took(step))
                .hmType(DesignTokens.TypeScale.caption)
                .foregroundStyle(Color.hmMuted)
                .monospacedDigit()
        }
        .frame(minHeight: DesignTokens.Size.rowMinHeight)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(step.title))
        .accessibilityValue(Text(L.format("tasks.step.took", StepLook.took(step))))
    }
}

struct StepPage: View {
    let step: ProcessStep
    var picture: StepPictureLoader?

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
            if let sequence = step.imageSequence, let picture {
                Section {
                    StepPicture(sequence: sequence, load: picture, title: step.title, thumbnail: false)
                } header: {
                    title("tasks.step.picture")
                }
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

struct StepPicture: View {
    let sequence: Int
    let load: StepPictureLoader
    let title: String
    let thumbnail: Bool
    @State private var image: Image?
    @State private var failure: String?
    @State private var zoomed = false

    var body: some View {
        Group {
            if let image {
                if thumbnail {
                    framed(image)
                        .accessibilityHidden(true)
                } else {
                    Button { zoomed = true } label: { framed(image) }
                        .buttonStyle(.pressable)
                        .accessibilityLabel(Text(L.text("tasks.step.picture")))
                        .accessibilityIdentifier("tasks.step.picture")
                        #if os(iOS)
                        .fullScreenCover(isPresented: $zoomed) { AttachmentViewer(image: image, name: title) }
                        #endif
                }
            } else if let failure {
                if !thumbnail {
                    Text(L.text(failure))
                        .hmType(DesignTokens.TypeScale.secondary)
                        .foregroundStyle(Color.hmMuted)
                }
            } else {
                RoundedRectangle(cornerRadius: DesignTokens.Chat.codeRadius, style: .continuous)
                    .fill(Color.hmFill)
                    .frame(width: thumbnail ? DesignTokens.Chat.stepThumbWidth : nil, height: DesignTokens.Chat.stepThumbHeight)
            }
        }
        .task(id: sequence) {
            guard image == nil else { return }
            switch await load(sequence) {
            case let .shown(data):
                if let decoded = Self.decode(data) { image = decoded } else { failure = "tasks.step.pictureUnreadable" }
            case .gone:
                failure = "tasks.step.pictureGone"
            case .unreadable:
                failure = "tasks.step.pictureUnreadable"
            }
        }
    }

    @ViewBuilder
    private func framed(_ image: Image) -> some View {
        if thumbnail {
            image
                .resizable()
                .scaledToFill()
                .frame(width: DesignTokens.Chat.stepThumbWidth, height: DesignTokens.Chat.stepThumbHeight)
                .clipShape(RoundedRectangle(cornerRadius: DesignTokens.Chat.codeRadius / 2, style: .continuous))
        } else {
            image
                .resizable()
                .scaledToFit()
                .frame(maxWidth: .infinity)
                .clipShape(RoundedRectangle(cornerRadius: DesignTokens.Chat.codeRadius, style: .continuous))
        }
    }

    private static func decode(_ data: Data) -> Image? {
        #if canImport(UIKit)
        UIImage(data: data).map(Image.init(uiImage:))
        #elseif canImport(AppKit)
        NSImage(data: data).map(Image.init(nsImage:))
        #else
        nil
        #endif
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
