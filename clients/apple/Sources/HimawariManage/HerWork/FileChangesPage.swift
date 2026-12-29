import HimawariCore
import HimawariDesign
import QuickLook
import SwiftUI

struct FileVersionsPage: View {
    let store: OwnerFilesStore
    let file: OwnerFile
    @State private var versions: [OwnerFile]?
    @State private var failed = false

    var body: some View {
        GroupedPage(file.shownName) {
            if let versions {
                Section {
                    ForEach(Array(versions.enumerated()), id: \.element.fileId) { index, version in
                        let previous = versions.indices.contains(index + 1) ? versions[index + 1] : nil
                        if let previous {
                            NavigationLink {
                                FileChangesPage(store: store, file: version, base: previous, offersScope: false)
                            } label: {
                                FileVersionRow(store: store, version: version, previous: previous)
                            }
                        } else {
                            FileVersionRow(store: store, version: version, previous: nil)
                        }
                    }
                } header: {
                    Text(M.fileVersionsHint)
                        .foregroundStyle(Color.hmMuted)
                }
            }
        }
        .overlay {
            if versions == nil {
                if failed {
                    UnavailableState(M.fileVersionsLoadFailed, systemImage: "exclamationmark.triangle")
                } else {
                    ProgressView()
                }
            }
        }
        .toolbar {
            ToolbarItem(placement: .principal) {
                Text(file.name)
                    .font(.headline)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .accessibilityLabel(M.fileVersionsOf(file.name))
                    .accessibilityAddTraits(.isHeader)
            }
        }
        .task {
            do {
                versions = try await store.versions(of: file).sorted { $0.version > $1.version }
            } catch {
                failed = true
            }
        }
    }
}

private struct FileVersionRow: View {
    let store: OwnerFilesStore
    let version: OwnerFile
    let previous: OwnerFile?
    @State private var diff: OwnerFileDiff?

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(M.fileVersion(version.version))
                    .font(.body)
                Text(version.createdAt.formatted(.dateTime.month().day().hour().minute()))
                    .font(.subheadline)
                    .foregroundStyle(Color.hmMuted)
            }
            Spacer(minLength: 0)
            if previous == nil {
                Text(M.fileVersionFirst)
                    .font(.subheadline)
                    .foregroundStyle(Color.hmMuted)
            } else if let diff, diff.kind == .lines {
                DiffCounts(added: diff.added, removed: diff.removed)
            }
        }
        .frame(minHeight: DesignTokens.Size.minTapTarget)
        .accessibilityElement(children: .combine)
        .task(id: version.fileId) {
            guard let previous, diff == nil else { return }
            diff = try? await store.changes(of: version, since: previous)
        }
    }
}

struct DiffCounts: View {
    let added: Int
    let removed: Int

    var body: some View {
        (Text("+\(added)").foregroundStyle(DiffPalette.addedText) + Text(" \u{2212}\(removed)").foregroundStyle(DiffPalette.removedText))
            .font(.subheadline.monospacedDigit())
            .accessibilityLabel(M.diffCountsSpoken(added: added, removed: removed))
    }
}

enum DiffPalette {
    static var addedText: Color { DesignTokens.Colors.success.color }
    static var removedText: Color { DesignTokens.Colors.danger.color }
    static var addedLine: Color { DesignTokens.Colors.diffAddedLine.color }
    static var removedLine: Color { DesignTokens.Colors.diffRemovedLine.color }
    static var addedWord: Color { DesignTokens.Colors.diffAddedWord.color }
    static var removedWord: Color { DesignTokens.Colors.diffRemovedWord.color }
}

struct FileChangesPage: View {
    enum Scope: Hashable {
        case round
        case earliest
    }

    let store: OwnerFilesStore
    let file: OwnerFile
    let base: OwnerFile?
    let offersScope: Bool

    @State private var scope: Scope = .round
    @State private var earliest: OwnerFile?
    @State private var diff: OwnerFileDiff?
    @State private var failed = false
    @State private var expanded: Set<Int> = []
    @State private var afterLines: [String]?
    @State private var opening: URL?

    var body: some View {
        VStack(spacing: 0) {
            if offersScope, earliest != nil {
                Picker(M.diffScope, selection: $scope) {
                    Text(M.diffScopeRound).tag(Scope.round)
                    Text(M.diffScopeEarliest).tag(Scope.earliest)
                }
                .pickerStyle(.segmented)
                .padding(.horizontal)
                .padding(.bottom, 8)
            }
            content
        }
        .navigationTitle(file.shownName)
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            ToolbarItem(placement: .principal) {
                VStack(spacing: 0) {
                    Text(file.shownName)
                        .font(.headline)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Text(M.diffChangedAt(file.createdAt))
                        .font(.caption)
                        .foregroundStyle(Color.hmMuted)
                }
                .accessibilityElement(children: .combine)
            }
        }
        .quickLookPreview($opening)
        .task {
            guard offersScope else { return }
            let lineage = (try? await store.versions(of: file)) ?? []
            let first = lineage.min { $0.version < $1.version }
            if let first, first.fileId != file.fileId, lineage.count > 2 { earliest = first }
        }
        .task(id: scope) {
            diff = nil
            failed = false
            expanded = []
            do {
                diff = try await store.changes(of: file, since: scope == .earliest ? earliest : base)
            } catch {
                failed = true
            }
        }
    }

    @ViewBuilder
    private var content: some View {
        if let diff {
            switch diff.kind {
            case .lines: lines(diff)
            case .sideBySide: sideBySide(diff)
            case .tooLarge: unavailable(diff, title: M.diffTooLarge, detail: M.diffSizes(before: diff.before?.sizeBytes ?? 0, after: diff.after.sizeBytes))
            case .unavailable: unavailable(diff, title: M.diffUnavailable, detail: nil)
            }
        } else if failed {
            UnavailableState(M.diffLoadFailed, systemImage: "exclamationmark.triangle")
                .frame(maxHeight: .infinity)
        } else {
            ProgressView()
                .frame(maxHeight: .infinity)
        }
    }

    private func lines(_ diff: OwnerFileDiff) -> some View {
        DiffLinesList(
            rows: diff.rows(expanded: expanded, afterLines: afterLines),
            lineCount: max(diff.beforeLineCount, diff.afterLineCount),
            added: diff.added,
            removed: diff.removed
        ) { id in
            Task { await expand(id, diff: diff) }
        }
    }

    private func expand(_ id: Int, diff: OwnerFileDiff) async {
        if afterLines == nil {
            guard let data = try? await store.content(of: diff.after) else { return }
            afterLines = OwnerFileDiff.lines(of: String(decoding: data, as: UTF8.self), count: diff.afterLineCount)
        }
        expanded.insert(id)
    }

    private func sideBySide(_ diff: OwnerFileDiff) -> some View {
        ReadingPage {
            if diff.after.kind == .image {
                HStack(alignment: .top, spacing: 12) {
                    DiffImage(store: store, file: diff.before, label: M.diffBefore, tint: DiffPalette.removedText)
                    DiffImage(store: store, file: diff.after, label: M.diffAfter, tint: DiffPalette.addedText)
                }
                .padding()
            } else {
                unavailable(diff, title: M.diffNoLines, detail: nil)
            }
        }
    }

    private func unavailable(_ diff: OwnerFileDiff, title: String, detail: String?) -> some View {
        ReadingPage {
            VStack(spacing: 16) {
                ContentUnavailableView {
                    Label(wholeTitle: title, systemImage: "doc.text.magnifyingglass")
                } description: {
                    if let detail {
                        Text(detail).foregroundStyle(Color.hmMuted)
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
                if diff.kind != .unavailable {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 12) { versionButtons(diff) }
                        VStack(spacing: 12) { versionButtons(diff) }
                    }
                }
            }
            .frame(maxWidth: .infinity)
            .padding()
        }
        .defaultScrollAnchor(.center, for: .alignment)
        .scrollBounceBehavior(.basedOnSize)
    }

    @ViewBuilder
    private func versionButtons(_ diff: OwnerFileDiff) -> some View {
        if let before = diff.before, before.canOpen {
            Button(M.diffOpenBefore) { open(before) }
                .buttonStyle(.bordered)
        }
        if diff.after.canOpen {
            Button(M.diffOpenAfter) { open(diff.after) }
                .buttonStyle(.bordered)
        }
    }

    private func open(_ version: OwnerFile) {
        Task { opening = try? await store.openCopy(version) }
    }
}

struct DiffLinesList: View {
    let rows: [OwnerFileDiff.Row]
    let lineCount: Int
    let added: Int
    let removed: Int
    var counts: AnyView? = nil
    let expand: (Int) -> Void

    var body: some View {
        let digits = String(max(lineCount, 1)).count
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                if let counts {
                    counts
                } else {
                    DiffCounts(added: added, removed: removed)
                }
                Spacer()
            }
            .padding(.horizontal)
            .padding(.bottom, 8)
            Divider()
            if rows.isEmpty {
                UnavailableState(M.diffNothing, systemImage: "equal")
                    .frame(maxHeight: .infinity)
            } else {
                ReadingPage {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(rows) { row in
                            switch row {
                            case .line(let line):
                                DiffLineRow(line: line, digits: digits)
                            case .folded(let id, let count):
                                Button {
                                    expand(id)
                                } label: {
                                    Text(M.diffFolded(count))
                                        .font(.footnote)
                                        .foregroundStyle(Color.hmMuted)
                                        .padding(.vertical, SL.groupGap)
                                        .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.minTapTarget)
                                        .background(Color.hmFill)
                                        .contentShape(Rectangle())
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

struct DiffLineRow: View {
    let line: OwnerFileDiff.Line
    let digits: Int
    var selectable = true
    @ScaledMetric(relativeTo: .footnote) private var digitWidth = DesignTokens.Her.diffDigitWidth

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 4) {
            number(line.oldNumber)
            number(line.newNumber)
            Text(sign)
                .foregroundStyle(signColor)
                .frame(width: digitWidth, alignment: .center)
            if selectable {
                content.textSelection(.enabled)
            } else {
                content
            }
        }
        .font(.system(.footnote, design: .monospaced))
        .padding(.vertical, 2)
        .padding(.trailing, 8)
        .background(background)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(M.diffLineSpoken(line))
        .accessibilityAddTraits(.isStaticText)
        .accessibilityRespondsToUserInteraction(false)
    }

    private var content: some View {
        Text(attributed)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func number(_ value: Int?) -> some View {
        Text(value.map(String.init) ?? "")
            .foregroundStyle(Color.hmMuted)
            .frame(width: digitWidth * CGFloat(digits + 1), alignment: .trailing)
    }

    private var sign: String {
        switch line.change {
        case .added: "+"
        case .removed: "\u{2212}"
        case .context: " "
        }
    }

    private var signColor: Color {
        line.change == .removed ? DiffPalette.removedText : DiffPalette.addedText
    }

    private var background: Color {
        switch line.change {
        case .added: DiffPalette.addedLine
        case .removed: DiffPalette.removedLine
        case .context: .clear
        }
    }

    private var attributed: AttributedString {
        var text = AttributedString()
        for part in line.parts {
            var piece = AttributedString(part.text)
            if part.changed {
                piece.backgroundColor = line.change == .removed ? DiffPalette.removedWord : DiffPalette.addedWord
            }
            text += piece
        }
        return text
    }
}

private struct DiffImage: View {
    let store: OwnerFilesStore
    let file: OwnerFile?
    let label: String
    let tint: Color
    @State private var picture: DataPicture?
    @State private var loaded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label)
                .font(.caption)
                .foregroundStyle(tint)
            ZStack {
                RoundedRectangle(cornerRadius: DesignTokens.Her.diffImageRadius, style: .continuous)
                    .fill(Color.hmFill)
                if let picture {
                    picture
                        .clipShape(RoundedRectangle(cornerRadius: DesignTokens.Her.diffImageRadius, style: .continuous))
                } else if file != nil, !loaded {
                    ProgressView()
                }
            }
            .aspectRatio(1, contentMode: .fit)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text("\(label) \(file?.name ?? "")"))
        .task(id: file?.fileId) {
            defer { loaded = true }
            guard let file, let data = try? await store.content(of: file) else { return }
            let decoded = DataPicture(data: data)
            if decoded.isReadable { picture = decoded }
        }
    }
}

public struct MessageFileChangesPage: View {
    let store: OwnerFilesStore
    let fileId: String
    @State private var file: OwnerFile?
    @State private var failed = false

    public init(store: OwnerFilesStore, fileId: String) {
        self.store = store
        self.fileId = fileId
    }

    public var body: some View {
        Group {
            if let file {
                FileChangesPage(store: store, file: file, base: nil, offersScope: true)
            } else if failed {
                UnavailableState(M.diffLoadFailed, systemImage: "exclamationmark.triangle")
            } else {
                ProgressView()
            }
        }
        .task(id: fileId) {
            guard file == nil else { return }
            if let found = try? await store.file(id: fileId) { file = found } else { failed = true }
        }
    }
}
