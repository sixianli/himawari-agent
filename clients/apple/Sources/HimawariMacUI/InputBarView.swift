#if os(macOS)
import HimawariChat
import HimawariCore
import HimawariDesign
import SwiftUI
import UniformTypeIdentifiers

struct InputBarView: View {
    @Bindable var model: InputBarModel
    let submit: () -> Void
    let openMain: () -> Void
    let close: () -> Void
    @Environment(\.chatKeepsSecret) private var keepsSecret
    @FocusState private var focused: Bool

    var body: some View {
        GlassPanel(radius: DesignTokens.Mac.inputBarRadius) {
            if let secret = model.keeping, let keepsSecret {
                keepsSecret(secret.password, model.secretKept) { model.keeping = nil }
            } else {
                asking
            }
        }
        .frame(width: DesignTokens.Mac.inputBarWidth)
        .onDrop(of: [.fileURL], isTargeted: nil) { providers in
            guard model.asked == nil, model.keeping == nil else { return false }
            Self.loadFiles(providers) { model.add(files: $0) }
            return true
        }
    }

    private var asking: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let asked = model.asked {
                question(asked.text)
                answer
            } else {
                if !model.pieces.isEmpty { chips }
                field
                if let held = model.held {
                    HeldSecretBar(place: held.place) {
                        model.send(checked: true)
                    } keep: {
                        model.keeping = SecretToKeep(password: held.value)
                    }
                    .padding(.horizontal, DesignTokens.Mac.inputPaddingX)
                    .padding(.bottom, DesignTokens.Mac.inputPaddingY)
                }
            }
            Divider()
            foot
        }
    }

    private var chips: some View {
        FlowRow(spacing: DesignTokens.Mac.inputChipGap) {
            ForEach(model.pieces) { piece in
                ContextChipView(piece: piece) { model.remove(piece.id) }
            }
        }
        .padding(.horizontal, DesignTokens.Mac.inputChipPaddingX)
        .padding(.top, DesignTokens.Mac.inputChipPaddingTop)
    }

    private var field: some View {
        HStack(spacing: DesignTokens.Mac.inputGap) {
            TextField(L.text("input.placeholder"), text: $model.draft, axis: .vertical)
                .textFieldStyle(.plain)
                .hmType(DesignTokens.TypeScale.macInput)
                .foregroundStyle(Color.hmText)
                .lineLimit(1...4)
                .focused($focused)
                .onSubmit(submit)
                .disabled(model.sending)
                .accessibilityIdentifier("input.field")
            if model.sending { ProgressView().controlSize(.small) }
        }
        .padding(.horizontal, DesignTokens.Mac.inputPaddingX)
        .padding(.vertical, DesignTokens.Mac.inputPaddingY)
        .onAppear { focused = true }
    }

    private func question(_ text: String) -> some View {
        Text(text)
            .hmType(DesignTokens.TypeScale.macInput)
            .foregroundStyle(Color.hmText)
            .lineLimit(4)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, DesignTokens.Mac.inputPaddingX)
            .padding(.vertical, DesignTokens.Mac.inputPaddingY)
    }

    @ViewBuilder
    private var answer: some View {
        if let text = model.answer {
            Divider()
            ScrollView {
                FileMarkdownBody(text: text)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, DesignTokens.Mac.inputPaddingX)
                    .padding(.vertical, DesignTokens.Mac.inputAnswerPaddingY)
            }
            .frame(maxHeight: DesignTokens.Mac.inputAnswerMaxHeight)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("input.answer")
        } else if let line = model.runningProcess {
            Divider()
            ProcessRowView(line: line)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, DesignTokens.Mac.inputPaddingX)
                .padding(.vertical, DesignTokens.Mac.inputAnswerPaddingY)
        } else if model.waits {
            Divider()
            ProgressView()
                .controlSize(.small)
                .padding(.horizontal, DesignTokens.Mac.inputPaddingX)
                .padding(.vertical, DesignTokens.Mac.inputAnswerPaddingY)
        }
    }

    private var foot: some View {
        HStack(spacing: DesignTokens.Mac.inputFootGap) {
            footNote
                .frame(maxWidth: .infinity, alignment: .leading)
            if model.asked == nil {
                if model.held == nil {
                    KeyHint(title: L.text("input.send"), key: "↩", action: submit)
                        .disabled(!model.canSend)
                }
            } else {
                KeyHint(title: L.text("menu.open"), key: "↩", action: openMain)
                    .keyboardShortcut(.defaultAction)
                    .accessibilityIdentifier("input.open")
            }
            KeyHint(title: L.text("input.close"), key: "esc", action: close)
                .keyboardShortcut(.cancelAction)
        }
        .hmType(DesignTokens.TypeScale.secondary)
        .foregroundStyle(Color.hmMuted)
        .padding(.horizontal, DesignTokens.Mac.inputFootPaddingX)
        .padding(.vertical, DesignTokens.Mac.inputFootPaddingY)
    }

    @ViewBuilder
    private var footNote: some View {
        if let problem = model.problem {
            Text(Self.text(for: problem)).foregroundStyle(Color.hmDanger)
        } else if model.queuedOffline {
            Text(L.text("input.offline"))
        } else if model.justKept {
            Text(HeldSecretWords.kept)
        } else if model.asked != nil {
            Text(L.text("input.alsoInChat"))
        } else {
            Spacer(minLength: 0)
        }
    }

    static func text(for problem: InputBarModel.Problem) -> String {
        switch problem {
        case .tooMany: L.text("input.tooMany")
        case .tooLong: L.text("input.tooLong")
        case .attachmentsUnsupported: L.text("input.attachmentsUnsupported")
        case let .fileTooLarge(bytes, limit): L.format("input.fileTooLarge", ChatFileSize.text(bytes), ChatFileSize.text(limit))
        case .unreadable: L.text("input.unreadable")
        case .uploadFailed: L.text("input.uploadFailed")
        case .sendFailed: L.text("input.sendFailed")
        }
    }

    static func loadFiles(_ providers: [NSItemProvider], into deliver: @escaping @MainActor ([URL]) -> Void) {
        let files = providers.filter { $0.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) }
        guard !files.isEmpty else { return }
        Task { @MainActor in
            var urls: [URL] = []
            for provider in files {
                if let url = await fileURL(provider) { urls.append(url) }
            }
            if !urls.isEmpty { deliver(urls) }
        }
    }

    private static func fileURL(_ provider: NSItemProvider) async -> URL? {
        await withCheckedContinuation { continuation in
            _ = provider.loadObject(ofClass: URL.self) { url, _ in continuation.resume(returning: url) }
        }
    }
}

private struct KeyHint: View {
    let title: String
    let key: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: DesignTokens.Mac.statusBadgeGap) {
                Text(title)
                Text(key)
                    .padding(.horizontal, DesignTokens.Mac.keyPaddingX)
                    .padding(.vertical, DesignTokens.Mac.keyPaddingY)
                    .background(Color.hmFill, in: .rect(cornerRadius: DesignTokens.Mac.keyRadius, style: .continuous))
                    .accessibilityHidden(true)
            }
        }
        .buttonStyle(KeyHintStyle())
    }
}

private struct KeyHintStyle: ButtonStyle {
    @State private var hovering = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(hovering || configuration.isPressed ? Color.hmText : Color.hmMuted)
            .contentShape(Rectangle())
            .onHover { hovering = $0 }
    }
}

struct FlowRow: Layout {
    let spacing: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = arrange(width: proposal.width ?? .infinity, subviews: subviews)
        let height = rows.reduce(0) { $0 + $1.height } + spacing * CGFloat(max(rows.count - 1, 0))
        let width = rows.map(\.width).max() ?? 0
        return CGSize(width: proposal.width ?? width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in arrange(width: bounds.width, subviews: subviews) {
            var x = bounds.minX
            for index in row.indices {
                let size = subviews[index].sizeThatFits(.unspecified)
                subviews[index].place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
                x += size.width + spacing
            }
            y += row.height + spacing
        }
    }

    private struct Row {
        var indices: [Int] = []
        var width: CGFloat = 0
        var height: CGFloat = 0
    }

    private func arrange(width: CGFloat, subviews: Subviews) -> [Row] {
        var rows: [Row] = []
        var current = Row()
        for index in subviews.indices {
            let size = subviews[index].sizeThatFits(.unspecified)
            let needed = current.indices.isEmpty ? size.width : current.width + spacing + size.width
            if needed > width, !current.indices.isEmpty {
                rows.append(current)
                current = Row()
            }
            current.width = current.indices.isEmpty ? size.width : current.width + spacing + size.width
            current.height = max(current.height, size.height)
            current.indices.append(index)
        }
        if !current.indices.isEmpty { rows.append(current) }
        return rows
    }
}
#endif
