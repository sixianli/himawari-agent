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
            Text(step.said.placeOnOneLine)
                .hmType(DesignTokens.TypeScale.body)
                .foregroundStyle(Color.hmText)
                .lineLimit(step.isOnOwnerMac ? 3 : 2)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let sequence = step.imageSequence, let picture {
                StepPicture(sequence: sequence, load: picture, title: step.said, thumbnail: true)
            }
            Text(StepLook.took(step))
                .hmType(DesignTokens.TypeScale.caption)
                .foregroundStyle(Color.hmMuted)
                .monospacedDigit()
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(step.said))
        .accessibilityValue(Text(L.format("tasks.step.took", StepLook.took(step))))
    }
}

struct StepPage: View {
    let step: ProcessStep
    var picture: StepPictureLoader?

    var body: some View {
        GroupedPage(step.said) {
            Section {
                HStack(spacing: DesignTokens.Size.rowGap) {
                    Icon(StepLook.icon(step), size: DesignTokens.IconSize.listRow)
                        .foregroundStyle(Color.hmText)
                    Text(step.said)
                        .hmType(DesignTokens.TypeScale.body)
                        .foregroundStyle(Color.hmText)
                        .textSelection(.enabled)
                }
                LabeledContent {
                    Text(StepLook.took(step))
                        .foregroundStyle(Color.hmMuted)
                        .monospacedDigit()
                } label: {
                    Text(L.text(StepLook.status(step)))
                        .foregroundStyle(step.phase == .failed ? Color.hmDanger : Color.hmText)
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("tasks.step.status")
            }
            if let sequence = step.imageSequence, let picture {
                Section {
                    StepPicture(sequence: sequence, load: picture, title: step.said, thumbnail: false)
                } header: {
                    title("tasks.step.picture")
                }
            }
            if let output = step.output {
                ContentSections(L.text("tasks.step.output"), text: output, fields: step.outputFields)
            }
            if let input = step.input, JSONReading.hasContent(input) {
                ContentSections(L.text("tasks.step.input"), text: input, fields: step.inputFields)
            }
        }
    }

    private func title(_ key: String) -> some View {
        Text(L.text(key))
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
    #if os(macOS)
    @State private var data = Data()
    #else
    @State private var zoomed = false
    #endif

    var body: some View {
        Group {
            if let image {
                if thumbnail {
                    framed(image)
                        .accessibilityHidden(true)
                } else {
                    Button(action: enlarge) { framed(image) }
                        .buttonStyle(.pressable)
                        .accessibilityLabel(Text(L.text("tasks.step.picture")))
                        .accessibilityIdentifier("tasks.step.picture")
                        #if os(iOS)
                        .fullScreenCover(isPresented: $zoomed) { AttachmentViewer(image: image, name: title) }
                        #endif
                    if let failure {
                        Text(L.text(failure))
                            .hmType(DesignTokens.TypeScale.secondary)
                            .foregroundStyle(Color.hmDanger)
                    }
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
                #if os(macOS)
                self.data = data
                #endif
                if let decoded = Self.decode(data) { image = decoded } else { failure = "tasks.step.pictureUnreadable" }
            case .gone:
                failure = "tasks.step.pictureGone"
            case .unreadable:
                failure = "tasks.step.pictureUnreadable"
            }
        }
    }

    private func enlarge() {
        #if os(macOS)
        do { try MacFiles.open(data, named: title) } catch { failure = "tasks.step.pictureUnreadable" }
        #else
        zoomed = true
        #endif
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
