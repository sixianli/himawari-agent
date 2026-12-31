#if os(macOS)
import HimawariCore
import HimawariDesign
import SwiftUI

@MainActor
@Observable
public final class ChatSide {
    enum Page: Equatable {
        case steps(ShownSteps)
        case background
        case file(MessageFile)
        case changes(MessageFile)
        case note(NotedFiles)
        case receipt(ShownReceipt)
        case why(ShownWhy)

        var id: String {
            switch self {
            case .steps(let shown): "steps:\(shown.runId)"
            case .background: "background"
            case .file(let file): "file:\(file.fileId)"
            case .changes(let file): "changes:\(file.fileId)"
            case .note(let noted): "note:\(noted.id)"
            case .receipt(let shown): "receipt:\(shown.id)"
            case .why(let shown): "why:\(shown.id)"
            }
        }
    }

    private(set) var page: Page?
    public private(set) var openings = 0
    public var hasRoom = true

    public init() {}

    public var isOpen: Bool { page != nil }
    var isShown: Bool { isOpen && hasRoom }

    func open(_ page: Page) {
        self.page = page
        openings += 1
    }

    func toggle(_ page: Page) {
        if isShown, self.page?.id == page.id { close() } else { open(page) }
    }

    public func close() {
        page = nil
    }

    func putAway(_ shownId: String?) {
        guard let page, page.id == shownId else { return }
        close()
    }
}

extension EnvironmentValues {
    @Entry public var chatSide: ChatSide? = nil
}

struct ChatSideInspector<Shown: View>: ViewModifier {
    let side: ChatSide
    let coversTheChat: Bool
    @ViewBuilder let page: (ChatSide.Page) -> Shown

    func body(content: Content) -> some View {
        if coversTheChat {
            content
                .accessibilityHidden(side.isOpen)
                .overlay { if side.isOpen { opened } }
        } else {
            let shownId = side.page?.id
            content.inspector(isPresented: Binding(get: { side.isShown }, set: { if !$0 { side.putAway(shownId) } })) {
                opened
                    .inspectorColumnWidth(
                        min: DesignTokens.Mac.inspectorMinWidth,
                        ideal: DesignTokens.Mac.inspectorWidth,
                        max: DesignTokens.Mac.inspectorMaxWidth
                    )
            }
        }
    }

    private var opened: some View {
        Group {
            if let shown = side.page {
                PaneStack(close: { side.close() }) { page(shown) }
                    .id(shown.id)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.hmBackground)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat.side")
    }
}

struct ChatFilePage: View {
    let store: ChatStore
    let file: MessageFile
    @State private var working = false
    @State private var problem: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: DesignTokens.Mac.detailGap) {
                FilePicture(
                    id: file.fileId,
                    name: file.name,
                    mediaType: file.mediaType,
                    playsInWebView: file.playsInWebView,
                    size: CGSize(width: DesignTokens.Mac.inspectorMaxWidth, height: DesignTokens.Mac.inspectorPreview)
                ) { [store, file] in await store.previewCopy(of: file) }
                    .frame(maxWidth: .infinity)
                    .frame(height: DesignTokens.Mac.inspectorPreview)
                    .clipShape(.rect(cornerRadius: DesignTokens.Mac.detailPreviewRadius, style: .continuous))
                    .onDrag { MacFiles.dragged(named: file.name) { [store, file] in try await store.openCopy(of: file) } }
                Text(line)
                    .hmType(DesignTokens.TypeScale.body)
                    .foregroundStyle(Color.hmMuted)
                    .textSelection(.enabled)
                DetailButtons {
                    Button(L.text("chat.file.open")) { use { MacFiles.open($0) } }
                        .accessibilityIdentifier("chat.side.file.open")
                    Button(L.text("chat.file.saveTo")) { use { _ = try MacFiles.save($0, named: file.name) } }
                        .accessibilityIdentifier("chat.side.file.save")
                }
                .disabled(working)
                if let problem {
                    Text(problem)
                        .hmType(DesignTokens.TypeScale.secondary)
                        .foregroundStyle(Color.hmDanger)
                }
            }
            .padding(DesignTokens.Mac.inspectorPadding)
        }
        .notedTitle(file.name)
    }

    private var line: String {
        [file.name, file.version > 1 ? L.format("chat.file.version", file.version) : nil, FileType.describe(name: file.name, bytes: file.sizeBytes)]
            .compactMap { $0 }
            .joined(separator: " · ")
    }

    private func use(_ action: @escaping @MainActor (URL) throws -> Void) {
        working = true
        problem = nil
        Task {
            defer { working = false }
            let copy: URL
            do {
                copy = try await store.openCopy(of: file)
            } catch {
                problem = L.text("chat.file.openFailed")
                return
            }
            do {
                try action(copy)
            } catch {
                problem = L.text("chat.file.saveFailed")
            }
        }
    }
}
#endif
