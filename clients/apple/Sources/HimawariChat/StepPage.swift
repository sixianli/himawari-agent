import HimawariCore
import HimawariDesign
import SwiftUI

typealias StepPictureLoader = @Sendable (Int) async -> StepImage
public typealias PhotoSheetDrawer = @Sendable (_ photoIds: [String], _ firstNumber: Int) async -> Data?

extension EnvironmentValues {
    @Entry public var chatDrawsPhotoSheet: PhotoSheetDrawer? = nil
}

struct StepRow: View {
    let step: ProcessStep
    var result: StepResult?
    var picture: StepPictureLoader?

    var body: some View {
        HStack(alignment: .top, spacing: DesignTokens.Size.rowGap) {
            StepIcon(StepLook.icon(step), app: step.outsideApp, size: DesignTokens.IconSize.listRow)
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
    var round: [ProcessStep] = []

    var body: some View {
        let search = PhotoSearchStep(step)
        GroupedPage(step.heading(result)) {
            if let search { PhotoSearchRows(search: search) }
            if let files = FileSearchStep(step) { FileSearchRows(search: files, opened: files.opened(by: round)) }
            if let messages = MessageSearchStep(step) { MessageSearchRows(search: messages) }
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
            if let search, !search.photoIds.isEmpty {
                PhotoSheetSection(search: search, picked: search.picked(by: round), title: step.heading(result))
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

private struct PhotoSearchRows: View {
    let search: PhotoSearchStep

    var body: some View {
        Section {
            row("tasks.photos.where", L.text("tasks.photos.onPhone"))
            if !search.words.isEmpty { row("tasks.photos.words", list(search.words)) }
            if !search.scenes.isEmpty { row("tasks.photos.scenes", list(search.scenes)) }
            if let near = search.near { row("tasks.photos.near", near) }
            if let taken = SearchFact.time(from: search.from, to: search.to) { row("tasks.photos.taken", taken) }
        }
    }

    private func row(_ label: String, _ value: String) -> some View { SearchFact(label: L.text(label), value: value) }

    private func list(_ items: [String]) -> String { SearchFact.list(items) }
}

private struct FileSearchRows: View {
    let search: FileSearchStep
    let opened: Set<String>

    var body: some View {
        Section {
            if !search.folders.isEmpty { SearchFact(label: L.text("tasks.photos.where"), value: SearchFact.list(search.folders)) }
            if !search.words.isEmpty { SearchFact(label: L.text("tasks.files.words"), value: SearchFact.list(search.words)) }
            if !search.types.isEmpty { SearchFact(label: L.text("tasks.files.types"), value: SearchFact.list(search.types)) }
            if let changed = SearchFact.time(from: search.from, to: search.to) { SearchFact(label: L.text("tasks.files.changed"), value: changed) }
        } footer: {
            if search.files.isEmpty { Text(L.text("tasks.files.note")).foregroundStyle(Color.hmMuted) }
        }
        if !search.files.isEmpty {
            Section {
                ForEach(search.files) { file in
                    LabeledContent {
                        Text(L.text(opened.contains(file.id) ? "tasks.files.read" : "tasks.files.notOpened")).foregroundStyle(Color.hmMuted)
                    } label: {
                        Label {
                            Text(file.name).foregroundStyle(Color.hmText)
                        } icon: {
                            RowIcon(FileType.icon(forName: file.name))
                        }
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("tasks.files.found")
                }
            } header: {
                Text(L.text("tasks.files.list")).foregroundStyle(Color.hmMuted)
            }
        }
    }
}

private struct MessageSearchRows: View {
    let search: MessageSearchStep

    var body: some View {
        if hasFacts {
            Section {
                switch search.place {
                case .mac:
                    SearchFact(label: L.text("tasks.photos.where"), value: L.text("tasks.messages.mac"))
                case let .recentOnly(days):
                    SearchFact(label: L.text("tasks.messages.mac"), value: L.text("tasks.messages.macAway"))
                    SearchFact(label: days.map { L.format("tasks.messages.recentDays", $0) } ?? L.text("tasks.messages.recent"), value: L.text(search.lines.isEmpty ? "tasks.messages.recentNone" : "tasks.messages.recentUsed"))
                case .nowhere:
                    EmptyView()
                }
                if !search.people.isEmpty { SearchFact(label: L.text("tasks.messages.people"), value: SearchFact.list(search.people)) }
                if !search.words.isEmpty { SearchFact(label: L.text("tasks.messages.words"), value: SearchFact.list(search.words)) }
                if let sent = SearchFact.time(from: search.from, to: search.to) { SearchFact(label: L.text("tasks.messages.sent"), value: sent) }
            }
        }
        if !search.lines.isEmpty {
            Section {
                ForEach(search.lines.indices, id: \.self) { index in
                    let line = search.lines[index]
                    VStack(alignment: .leading, spacing: DesignTokens.Chat.backgroundRowLineGap) {
                        Text(line.text).hmType(DesignTokens.TypeScale.body).foregroundStyle(Color.hmText)
                        Text(origin(of: line)).hmType(DesignTokens.TypeScale.secondary).foregroundStyle(Color.hmMuted)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("tasks.messages.line")
                }
            } header: {
                Text(L.format("tasks.messages.list", search.lines.count)).foregroundStyle(Color.hmMuted)
            }
        }
    }

    private var hasFacts: Bool {
        search.place != .nowhere || !search.people.isEmpty || !search.words.isEmpty || SearchFact.time(from: search.from, to: search.to) != nil
    }

    private func origin(of line: MessageSearchStep.Line) -> String {
        let sender = line.sender ?? L.text("tasks.messages.you")
        let time = line.at?.formatted(date: .abbreviated, time: .shortened)
        return [sender, line.group ?? "", time ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

private struct SearchFact: View {
    let label: String
    let value: String

    var body: some View {
        LabeledContent {
            Text(value)
                .foregroundStyle(Color.hmMuted)
                .multilineTextAlignment(.trailing)
        } label: {
            Text(label).foregroundStyle(Color.hmText)
        }
        .accessibilityElement(children: .combine)
    }

    static func list(_ items: [String]) -> String {
        items.joined(separator: L.text("tasks.photos.separator"))
    }

    static func time(from: Date?, to: Date?) -> String? {
        func day(_ date: Date) -> String { date.formatted(date: .abbreviated, time: .omitted) }
        return switch (from, to) {
        case let (from?, to?): from <= to ? (from ..< to).formatted(date: .abbreviated, time: .omitted) : nil
        case let (from?, nil): L.format("tasks.photos.since", day(from))
        case let (nil, to?): L.format("tasks.photos.before", day(to))
        case (nil, nil): nil
        }
    }
}

private struct PhotoSheetSection: View {
    let search: PhotoSearchStep
    let picked: [CGRect]
    let title: String
    @Environment(\.chatDrawsPhotoSheet) private var draw
    @State private var drawn = false

    var body: some View {
        Section {
            StepPicture(sequence: search.firstNumber, load: loader, title: title, thumbnail: false, name: "tasks.photos.sheet", gone: "tasks.photos.sheetElsewhere", picked: picked, drawn: $drawn)
        } header: {
            Text(L.text("tasks.photos.sheet")).foregroundStyle(Color.hmMuted)
        } footer: {
            if drawn, !picked.isEmpty { Text(L.text("tasks.photos.picked")).foregroundStyle(Color.hmMuted) }
        }
    }

    private var loader: StepPictureLoader {
        let draw = draw, photoIds = search.photoIds
        return { first in await draw?(photoIds, first).map(StepImage.shown) ?? .gone }
    }
}

private struct PickedPhotos: View {
    let places: [CGRect]

    var body: some View {
        GeometryReader { box in
            ForEach(places.indices, id: \.self) { index in
                let place = places[index]
                RoundedRectangle(cornerRadius: DesignTokens.Chat.codeRadius / 2, style: .continuous)
                    .strokeBorder(Color.hmLink, lineWidth: DesignTokens.Chat.pickedPhotoLine)
                    .frame(width: place.width * box.size.width, height: place.height * box.size.height)
                    .offset(x: place.minX * box.size.width, y: place.minY * box.size.height)
            }
        }
        .accessibilityHidden(true)
    }
}

struct StepPicture: View {
    let sequence: Int
    let load: StepPictureLoader
    let title: String
    let thumbnail: Bool
    var name = "tasks.step.picture"
    var gone = "tasks.step.pictureGone"
    var picked: [CGRect] = []
    var drawn: Binding<Bool> = .constant(false)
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
                        .accessibilityLabel(Text(L.text(name)))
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
                if let decoded = Self.decode(data) { image = decoded; drawn.wrappedValue = true } else { failure = "tasks.step.pictureUnreadable" }
            case .gone:
                failure = gone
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
                .overlay { PickedPhotos(places: picked).environment(\.colorScheme, .light) }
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

struct StepIcon: View {
    let icon: IconName
    let app: String?
    let size: CGFloat

    init(_ icon: IconName, app: String?, size: CGFloat) {
        self.icon = icon
        self.app = app
        self.size = size
    }

    var body: some View {
        if let app, icon != .alertCircle {
            ServiceLogo(.app(app), fallback: icon, size: size)
        } else {
            Icon(icon, size: size)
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
