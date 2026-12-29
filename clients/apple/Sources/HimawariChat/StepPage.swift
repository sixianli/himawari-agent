import HimawariCore
import HimawariDesign
import SwiftUI

typealias StepPictureLoader = @Sendable (Int) async -> StepImage

struct StepRow: View {
    let step: ProcessStep
    var result: StepResult?
    var picture: StepPictureLoader?

    var body: some View {
        HStack(alignment: .top, spacing: DesignTokens.Size.rowGap) {
            Icon(StepLook.icon(step), size: DesignTokens.IconSize.listRow)
                .foregroundStyle(Color.hmText)
            VStack(alignment: .leading, spacing: DesignTokens.Chat.backgroundRowLineGap) {
                Text(step.heading(result).placeOnOneLine)
                    .hmType(DesignTokens.TypeScale.body)
                    .foregroundStyle(Color.hmText)
                Text(step.ending(result))
                    .hmType(DesignTokens.TypeScale.secondary)
                    .foregroundStyle(Color.hmMuted)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if let sequence = step.imageSequence, let picture {
                StepPicture(sequence: sequence, load: picture, title: step.heading(result), thumbnail: true)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(step.heading(result)))
        .accessibilityValue(Text(step.ending(result)))
    }
}

struct StepPage: View {
    let step: ProcessStep
    var result: StepResult?
    var writing = false
    var picture: StepPictureLoader?

    var body: some View {
        GroupedPage(step.heading(result)) {
            if let result {
                Section {
                    Text(result.result)
                        .hmType(DesignTokens.TypeScale.body)
                        .foregroundStyle(Color.hmText)
                        .textSelection(.enabled)
                        .accessibilityIdentifier("tasks.step.result")
                } header: {
                    resultTitle
                }
            } else if writing {
                Section {
                    ProgressView()
                        .frame(maxWidth: .infinity, alignment: .leading)
                } header: {
                    resultTitle
                }
            }
            Section {
                LabeledContent {
                    Text(StepLook.took(step))
                        .foregroundStyle(Color.hmMuted)
                        .monospacedDigit()
                } label: {
                    Text(L.text(StepLook.status(step)))
                        .foregroundStyle(step.outcome == .failed ? Color.hmDanger : Color.hmText)
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("tasks.step.status")
            }
            if let sequence = step.imageSequence, let picture {
                Section {
                    StepPicture(sequence: sequence, load: picture, title: step.heading(result), thumbnail: false)
                } header: {
                    Text(L.text("tasks.step.picture"))
                        .foregroundStyle(Color.hmMuted)
                }
            }
            if StepRecordPage.hasContent(step) {
                Section {
                    PageLink {
                        StepRecordPage(step: step)
                    } label: {
                        Text(L.text("tasks.step.record"))
                            .foregroundStyle(Color.hmText)
                    }
                    .accessibilityIdentifier("tasks.step.record")
                }
            }
        }
    }

    private var resultTitle: some View {
        Text(L.text(step.outcome == .failed ? "tasks.step.why" : "tasks.step.result"))
            .foregroundStyle(Color.hmMuted)
    }
}

struct StepRecordPage: View {
    let step: ProcessStep

    static func hasContent(_ step: ProcessStep) -> Bool {
        step.tool != nil || step.output != nil || step.input.map(JSONReading.hasContent) == true
    }

    var body: some View {
        GroupedPage(L.text("tasks.step.record")) {
            if let tool = step.tool {
                Section {
                    LabeledContent {
                        Text(tool)
                            .foregroundStyle(Color.hmMuted)
                            .textSelection(.enabled)
                    } label: {
                        Text(L.text("tasks.step.tool"))
                            .foregroundStyle(Color.hmText)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("tasks.step.tool")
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
        switch step.outcome {
        case .failed: "tasks.step.failed"
        case .underWay: "tasks.step.running"
        case .stopped: "tasks.step.stopped"
        case .done: "tasks.step.done"
        }
    }

    static func took(_ step: ProcessStep) -> String {
        let seconds = max(0, step.endedAt.timeIntervalSince(step.startedAt))
        return Duration.seconds(seconds).formatted(.units(allowed: [.hours, .minutes, .seconds], width: .narrow, fractionalPart: .show(length: seconds < 10 ? 1 : 0)))
    }
}
