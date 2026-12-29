import HimawariCore
import HimawariDesign
import Observation
import SwiftUI

public enum HandoverSheetPhase: Equatable, Sendable {
    case editing
    case sending
    case finished(HandoverOutcome)
    case unpaired
    case unreadable
}

@MainActor
@Observable
public final class HandoverSheetModel {
    public var request = ""
    public private(set) var phase: HandoverSheetPhase
    public let entry: HandoverEntry
    public let contents: [HandoverContent]
    public let count: Int
    public let limit: Int?
    let phrases: [String]

    @ObservationIgnored private let desk: HandoverDesk?
    @ObservationIgnored private let now: () -> Date
    @ObservationIgnored public var closeDelay: Duration = HandoverSheetPhase.closeDelay
    @ObservationIgnored public var onClose: () -> Void = {}
    @ObservationIgnored public var onOpen: (URL) -> Void = { _ in }

    public init(
        entry: HandoverEntry,
        contents: [HandoverContent],
        count: Int,
        limit: Int?,
        desk: HandoverDesk?,
        now: @escaping () -> Date = Date.init
    ) {
        self.entry = entry
        self.contents = contents
        self.count = count
        self.limit = limit
        self.desk = desk
        self.phrases = desk?.phrases(for: contents) ?? []
        self.now = now
        if desk == nil { phase = .unpaired }
        else if contents.isEmpty { phase = .unreadable }
        else { phase = .editing }
    }

    init(demo entry: HandoverEntry, contents: [HandoverContent], count: Int? = nil, limit: Int? = nil, phrases: [String] = [], request: String, phase: HandoverSheetPhase) {
        self.entry = entry
        self.contents = contents
        self.count = count ?? contents.count
        self.limit = limit
        self.desk = nil
        self.phrases = phrases
        self.now = Date.init
        self.request = request
        self.phase = phase
    }

    public var tooMany: Bool {
        limit.map { count > $0 } ?? false
    }

    public var canSend: Bool {
        phase == .editing && !tooMany
    }

    var offeredPhrases: [String] {
        phase == .editing && request.allSatisfy(\.isWhitespace) ? phrases : []
    }

    func reuse(_ phrase: String) {
        request = phrase
    }

    public func submit() {
        guard canSend, let desk else { return }
        phase = .sending
        let handover = Handover(entry: entry, contents: contents, request: request, createdAt: now())
        Task {
            let outcome = await desk.hand(handover)
            if outcome == .delivered {
                onClose()
                return
            }
            phase = .finished(outcome)
            if phase.closesItself {
                try? await Task.sleep(for: closeDelay)
                onClose()
            }
        }
    }

    public func cancel() {
        if phase == .editing { desk?.discard(contents) }
        onClose()
    }

    public func followUp() {
        if let url = phase.followUpURL(entry) { onOpen(url) } else { onClose() }
    }

    var line: String? {
        if tooMany, let limit { return L.format("sheet.tooMany", limit, count) }
        return phase.line
    }
}

extension HandoverSheetPhase {
    public static let closeDelay: Duration = .seconds(1)

    var line: String? {
        switch self {
        case .editing, .sending: return nil
        case .unpaired: return L.text("outcome.unpaired")
        case .unreadable: return L.text("outcome.unreadable")
        case let .finished(outcome):
            switch outcome {
            case .delivered: return nil
            case .queued: return L.text("outcome.queued")
            case let .entryOff(entry): return L.text(entry == .share ? "outcome.off.share" : "outcome.off.safari")
            case .deviceRemoved: return L.text("outcome.removed")
            case let .failed(problem): return L.text("outcome.\(problem.rawValue)")
            }
        }
    }

    var followUpTitle: String? {
        switch self {
        case .finished(.entryOff): L.text("outcome.off.button")
        case .finished(.deviceRemoved), .unpaired: L.text("outcome.open")
        default: nil
        }
    }

    func followUpURL(_ entry: HandoverEntry) -> URL? {
        switch self {
        case .finished(.entryOff): HandoverLink.url(entry)
        case .finished(.deviceRemoved), .unpaired: HandoverLink.home
        default: nil
        }
    }

    var closesItself: Bool {
        switch self {
        case .finished(.delivered), .finished(.queued): true
        default: false
        }
    }

    var isDone: Bool {
        if case .finished(.delivered) = self { return true }
        return false
    }
}

public struct HandoverSheet: View {
    @Bindable private var model: HandoverSheetModel
    @FocusState private var typing: Bool

    public init(model: HandoverSheetModel) {
        self.model = model
    }

    public var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: DesignTokens.Handover.sheetGap) {
                    if let line = model.line {
                        Text(line)
                            .hmType(DesignTokens.TypeScale.body)
                            .foregroundStyle(Color.hmMuted)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("handover.line")
                    }
                    if let title = model.phase.followUpTitle {
                        Button(title, action: model.followUp)
                            .prominentButton()
                    }
                    if !model.contents.isEmpty {
                        HandoverPreview(contents: model.contents)
                        TextField(text: $model.request, prompt: Text(L.text("compose.placeholder")), axis: .vertical) {
                            Text(L.text("compose.placeholder"))
                        }
                        .hmType(DesignTokens.TypeScale.bubble)
                        .lineLimit(1...8)
                        .focused($typing)
                        .disabled(model.phase != .editing)
                        .accessibilityIdentifier("handover.request")
                        if !model.offeredPhrases.isEmpty {
                            HandoverPhraseRow(phrases: model.offeredPhrases, reuse: model.reuse)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(EdgeInsets(top: DesignTokens.Size.sheetPaddingTop, leading: DesignTokens.Size.sheetPaddingHorizontal, bottom: DesignTokens.Size.sheetPaddingBottom, trailing: DesignTokens.Size.sheetPaddingHorizontal))
            }
            .scrollDismissesKeyboard(.never)
            .navigationTitle(L.text("compose.title"))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(role: .cancel, action: model.cancel) {
                        Label(L.text("compose.cancel"), systemImage: "xmark")
                    }
                    .accessibilityIdentifier("handover.cancel")
                }
                ToolbarItem(placement: .confirmationAction) {
                    if model.phase == .sending {
                        ProgressView()
                            .accessibilityLabel(Text(L.text("compose.sending")))
                            .accessibilityIdentifier("handover.sending")
                    } else {
                        Button(role: .confirm, action: model.submit) {
                            Label(L.text("compose.send"), systemImage: "arrow.up")
                        }
                        .disabled(!model.canSend)
                        .accessibilityIdentifier("handover.send")
                    }
                }
            }
        }
        .task {
            if model.phase == .editing { typing = true }
        }
    }
}

struct HandoverPhraseRow: View {
    let phrases: [String]
    let reuse: @MainActor (String) -> Void
    @State private var width: CGFloat = 0

    var body: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Handover.previewGap) {
            Text(L.text("compose.said"))
                .hmType(DesignTokens.TypeScale.caption)
                .foregroundStyle(Color.hmMuted)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("handover.said")
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: DesignTokens.Handover.previewGap) {
                    ForEach(phrases, id: \.self) { phrase in
                        NoWiderThan(width: width) {
                            Button { reuse(phrase) } label: {
                                Text(phrase)
                                    .hmType(DesignTokens.TypeScale.body)
                                    .lineLimit(1)
                            }
                            .buttonStyle(.bordered)
                            .buttonBorderShape(.capsule)
                            .controlSize(.large)
                            .tint(Color.hmText)
                            .accessibilityIdentifier("handover.phrase")
                        }
                    }
                }
            }
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        }
    }
}

struct NoWiderThan: Layout {
    let width: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let view = subviews.first else { return .zero }
        let natural = view.sizeThatFits(.unspecified)
        guard width > 0, natural.width > width else { return natural }
        return view.sizeThatFits(ProposedViewSize(width: width, height: nil))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
    }
}

struct HandoverPreview: View {
    let contents: [HandoverContent]

    var body: some View {
        if contents.count == 1, let only = contents.first, case .image = only {
            HandoverPicture(content: only, height: DesignTokens.Handover.previewHeight)
        } else if contents.allSatisfy({ if case .image = $0 { true } else { false } }) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: DesignTokens.Handover.previewGap) {
                    ForEach(Array(contents.enumerated()), id: \.offset) { _, content in
                        HandoverPicture(content: content, height: DesignTokens.Handover.previewStripHeight)
                    }
                }
            }
        } else {
            ForEach(Array(contents.enumerated()), id: \.offset) { _, content in
                HandoverCard(content: content)
            }
        }
    }
}

struct HandoverPicture: View {
    let content: HandoverContent
    let height: CGFloat

    var body: some View {
        if case let .image(data, _, _) = content, let image = Self.image(data) {
            image
                .resizable()
                .scaledToFit()
                .frame(maxHeight: height)
                .clipShape(RoundedRectangle(cornerRadius: DesignTokens.Handover.previewRadius, style: .continuous))
                .accessibilityLabel(Text(L.text("sheet.image")))
                .accessibilityIdentifier("handover.picture")
        } else {
            HandoverCard(content: content)
        }
    }

    static func image(_ data: Data) -> Image? {
        #if canImport(UIKit)
        UIImage(data: data).map(Image.init(uiImage:))
        #elseif canImport(AppKit)
        NSImage(data: data).map(Image.init(nsImage:))
        #else
        nil
        #endif
    }
}

struct HandoverCard: View {
    let content: HandoverContent
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        HStack(spacing: DesignTokens.Size.rowGap - 2) {
            Icon(icon, size: DesignTokens.IconSize.listRow)
                .foregroundStyle(Color.hmMuted)
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .hmType(DesignTokens.TypeScale.body)
                    .foregroundStyle(Color.hmText)
                    .lineLimit(2)
                if let subtitle {
                    Text(subtitle)
                        .hmType(DesignTokens.TypeScale.caption)
                        .foregroundStyle(Color.hmMuted)
                        .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .himawariCard(padding: EdgeInsets(top: DesignTokens.Handover.cardPaddingVertical, leading: DesignTokens.Handover.cardPaddingHorizontal, bottom: DesignTokens.Handover.cardPaddingVertical, trailing: DesignTokens.Handover.cardPaddingHorizontal))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("handover.card")
    }

    private var title: String {
        switch content {
        case let .page(url, title, _), let .link(url, title):
            return title.flatMap { $0.isEmpty ? nil : $0 } ?? URL(string: url)?.host ?? url
        case let .text(text):
            return text
        case let .image(_, _, name):
            return name ?? L.text("sheet.image")
        case let .file(_, name, _):
            return name
        }
    }

    private var subtitle: String? {
        switch content {
        case let .page(url, _, _), let .link(url, _): url
        case let .file(_, _, bytes): ChatFileSize.text(bytes)
        case .text, .image: nil
        }
    }

    private var icon: IconName {
        switch content {
        case .image: .photo
        case .text: .fileText
        case let .file(_, name, _): FileType.icon(forName: name)
        default: .world
        }
    }
}
