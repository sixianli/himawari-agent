import HimawariCore
import HimawariDesign
import SwiftUI

struct DrawingSlots: Equatable, Sendable {
    struct Slot: Equatable, Sendable {
        let file: MessageFile?
        let height: CGFloat
    }

    static let none = DrawingSlots(slots: [:])
    let slots: [String: Slot]

    var keyText: String {
        slots.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value.file?.fileId ?? "")@\($0.value.height)" }.joined(separator: "&")
    }

    func settled(_ blocks: [AnswerBlock]) -> [AnswerBlock] {
        guard blocks.contains(where: \.isDrawing) else { return blocks }
        return blocks.compactMap { block in
            guard case let .drawing(drawing) = block, slots[drawing.source] == nil else { return block }
            return drawing.caption.isEmpty ? nil : .paragraph(drawing.caption)
        }
    }

    @MainActor
    static func make(for text: String, streaming: Bool, files: [String: MessageFile], width: CGFloat) -> DrawingSlots {
        guard text.contains("![") else { return .none }
        var slots: [String: Slot] = [:]
        for case let .drawing(drawing) in AnswerMarkdown.blocks(text, streaming: streaming) {
            if let file = files[drawing.source] {
                let drawn = DrawingStage.shared.drawn(file)
                if DrawingStage.shared.draws(file) { slots[drawing.source] = Slot(file: file, height: drawn.height(width: width)) }
            } else if streaming {
                slots[drawing.source] = Slot(file: nil, height: DrawnFile.start(width))
            }
        }
        return DrawingSlots(slots: slots)
    }
}

extension AnswerBlock {
    var isDrawing: Bool {
        if case .drawing = self { return true }
        return false
    }
}

struct DrawingBlock: View {
    let caption: String
    let file: MessageFile?
    var isLikeness = false
    let copy: DrawingCopy?
    let open: (MessageFile) -> Void
    @State private var width: CGFloat = 0
    @Environment(\.displayScale) private var scale

    var body: some View {
        let drawn = file.map { DrawingStage.shared.drawn($0) }
        ZStack(alignment: .topTrailing) {
            Color.hmFill
            if let file, let drawn {
                content(file, drawn)
                zoom(file)
            } else {
                waiting
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .clipShape(RoundedRectangle(cornerRadius: DesignTokens.Chat.drawingRadius, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(caption.isEmpty ? file?.name ?? L.text("chat.drawing") : caption))
        .accessibilityIdentifier(file.map { "chat.drawing.\($0.fileId)" } ?? "chat.drawing.writing")
    }

    private var waiting: some View {
        ProgressView()
            .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    @ViewBuilder
    private func content(_ file: MessageFile, _ drawn: DrawnFile) -> some View {
        if file.playsInWebView || file.isVectorPicture {
            page(file, drawn)
        } else {
            picture(file, drawn)
        }
    }

    @ViewBuilder
    private func page(_ file: MessageFile, _ drawn: DrawnFile) -> some View {
        if isLikeness {
            DrawingLikeness(file: file)
        } else {
            DrawingPageView(file: file, copy: copy)
                .opacity(drawn.phase == .live ? 1 : 0)
            switch drawn.phase {
            case .still:
                Button { DrawingStage.shared.wake(file) } label: { DrawingStill(file: file, fills: true) }
                    .buttonStyle(.pressable)
                    .accessibilityLabel(Text(L.text("chat.drawing.wake")))
            case .waiting:
                waiting
            case .live, .failed, .unreachable:
                EmptyView()
            }
            if drawn.isCut(width: width) {
                LinearGradient(colors: [.clear, Color.hmBubble], startPoint: .top, endPoint: .bottom)
                    .frame(height: DesignTokens.Chat.drawingFade)
                    .frame(maxHeight: .infinity, alignment: .bottom)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
        }
    }

    @ViewBuilder
    private func picture(_ file: MessageFile, _ drawn: DrawnFile) -> some View {
        if drawn.phase == .still, DrawingStage.shared.still(file) != nil {
            Button { open(file) } label: { DrawingStill(file: file, fills: false) }
                .buttonStyle(.pressable)
                .accessibilityLabel(Text(caption.isEmpty ? file.name : caption))
        } else {
            waiting
                .task(id: width) {
                    if width > 0 { await DrawingStage.shared.picture(of: file, copy: copy, width: width) }
                }
        }
    }

    private func zoom(_ file: MessageFile) -> some View {
        Button { open(file) } label: {
            Icon(.arrowsMaximize, size: DesignTokens.Chat.drawingZoomGlyph)
        }
        .buttonStyle(.glass)
        .buttonBorderShape(.circle)
        .controlSize(.small)
        .frame(width: DesignTokens.Size.minTapTarget, height: DesignTokens.Size.minTapTarget)
        .contentShape(Rectangle())
        .accessibilityLabel(Text(L.text("chat.drawing.zoom")))
        .accessibilityIdentifier("chat.drawing.zoom.\(file.fileId)")
    }
}

private struct DrawingStill: View {
    let file: MessageFile
    let fills: Bool

    var body: some View {
        if let picture = DrawingStage.shared.still(file) {
            #if os(iOS)
            Image(uiImage: picture).resizable().aspectRatio(contentMode: fills ? .fill : .fit).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            #else
            Image(nsImage: picture).resizable().aspectRatio(contentMode: fills ? .fill : .fit).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            #endif
        } else {
            ProgressView()
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}

#if os(iOS)
struct DrawingPageView: UIViewRepresentable {
    let file: MessageFile
    let copy: DrawingCopy?
    var fillsScreen = false

    func makeUIView(context: Context) -> DrawingHost { DrawingHost(file: file, copy: copy, fillsScreen: fillsScreen) }

    func updateUIView(_ view: DrawingHost, context: Context) {}
}

private struct DrawingLikeness: UIViewRepresentable {
    let file: MessageFile

    func makeUIView(context: Context) -> UIView {
        if let now = DrawingStage.shared.likeness(of: file) { return now }
        let view = UIImageView(image: DrawingStage.shared.still(file))
        view.contentMode = .scaleAspectFill
        view.clipsToBounds = true
        return view
    }

    func updateUIView(_ view: UIView, context: Context) {}

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UIView, context: Context) -> CGSize? {
        proposal.replacingUnspecifiedDimensions()
    }
}

struct DrawingFullScreen: View {
    let file: MessageFile
    let caption: String
    let copy: DrawingCopy?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let phase = DrawingStage.shared.drawn(file).phase
        NavigationStack {
            ZStack {
                DrawingPageView(file: file, copy: copy, fillsScreen: true)
                    .opacity(phase == .live ? 1 : 0)
                if phase != .live {
                    DrawingStill(file: file, fills: false)
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel(Text(caption.isEmpty ? file.name : caption))
                        .accessibilityIdentifier("chat.drawing.opening")
                }
            }
            .ignoresSafeArea(edges: .bottom)
            .background(Color.hmBackground)
            .onChange(of: phase) { _, now in
                if now == .failed || now == .unreachable { dismiss() }
            }
            .navigationTitle(caption.isEmpty ? file.name : caption)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L.text("chat.drawing.close")) { dismiss() }
                        .accessibilityIdentifier("chat.drawing.close")
                }
                ToolbarItem(placement: .primaryAction) {
                    ShareLink(item: LocalFileName.location(fileId: file.fileId, name: file.name, mediaType: file.mediaType))
                }
            }
        }
    }
}

struct OpenedDrawing: Identifiable {
    let file: MessageFile
    let caption: String
    var id: String { file.fileId }
}

@MainActor
final class AnswerDrawingView: UIView, HoldsStillWhenPulled {
    private let content: any UIView & UIContentView
    private(set) var file: MessageFile?

    init(_ block: DrawingBlock) {
        file = block.file
        content = Self.configuration(block).makeContentView()
        super.init(frame: .zero)
        content.frame = bounds
        content.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        addSubview(content)
        isAccessibilityElement = false
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError()
    }

    var keepsPresses: Bool {
        file.map { $0.playsInWebView || $0.isVectorPicture } ?? false
    }

    func show(_ block: DrawingBlock) {
        file = block.file
        content.configuration = Self.configuration(block)
    }

    private static func configuration(_ block: DrawingBlock) -> UIHostingConfiguration<DrawingBlock, EmptyView> {
        UIHostingConfiguration { block }.margins(.all, 0)
    }
}
#else
struct DrawingPageView: NSViewRepresentable {
    let file: MessageFile
    let copy: DrawingCopy?

    func makeNSView(context: Context) -> DrawingHost { DrawingHost(file: file, copy: copy, fillsScreen: false) }

    func updateNSView(_ view: DrawingHost, context: Context) {}
}

private struct DrawingLikeness: View {
    let file: MessageFile

    var body: some View {
        if let picture = DrawingStage.shared.still(file) {
            Image(nsImage: picture).resizable().scaledToFill()
        }
    }
}
#endif
