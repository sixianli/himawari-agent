import HimawariCore
import HimawariDesign
import SwiftUI

struct ProjectChangesPage: View {
    struct Spot: Identifiable {
        let path: String
        let line: Int

        var id: String { "\(path):\(line)" }
    }

    enum Source: Equatable {
        case version(Int?)
        case line(threadId: String, title: String)
    }

    let store: ProjectsStore
    let projectId: String
    let projectName: String
    let source: Source
    let links: ProjectLinks
    @State private var changes: [ProjectChangedFile]?
    @State private var failed = false
    #if os(iOS)
    @State private var spot: Spot?
    #endif

    var body: some View {
        Group {
            if let changes {
                if changes.isEmpty {
                    UnavailableState(M.projectNoChanges, systemImage: "equal")
                } else {
                    files(changes)
                }
            } else if failed {
                UnavailableState(M.projectLoadFailed, systemImage: "exclamationmark.triangle")
            } else {
                ProgressView()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .pageBackground()
        .notedTitle(M.projectChangesTitle)
        .task {
            guard changes == nil else { return }
            do {
                changes = switch source {
                case let .version(version): try await store.changes(projectId, version: version)
                case let .line(threadId, _): try await store.changes(projectId, line: threadId)
                }
            } catch {
                failed = true
            }
        }
        #if os(iOS)
        .sheet(item: $spot) { spot in
            ProjectSuggestionSheet(spot: spot) { say($0, at: spot) }
        }
        #endif
    }

    private func say(_ words: String, at spot: Spot) {
        links.say(M.projectSuggestion(project: projectName, path: spot.path, line: spot.line, source: source, words: words))
    }

    private func files(_ files: [ProjectChangedFile]) -> some View {
        ReadingPage {
            LazyVStack(alignment: .leading, spacing: 0, pinnedViews: .sectionHeaders) {
                Text(M.projectTapALine)
                    .font(.footnote)
                    .foregroundStyle(Color.hmMuted)
                    .padding(.horizontal)
                    .padding(.bottom, 8)
                ForEach(files) { file in
                    Section {
                        #if os(iOS)
                        ProjectChangedLines(file: file) { line, number, digits in
                            ProjectLineButton(line: line, digits: digits) { spot = Spot(path: file.path, line: number) }
                        }
                        #else
                        ProjectChangedLines(file: file) { line, number, digits in
                            let spot = Spot(path: file.path, line: number)
                            ProjectSuggestionLine(line: line, digits: digits, spot: spot) { say($0, at: spot) }
                        }
                        #endif
                    } header: {
                        ProjectChangedHeader(file: file)
                    }
                }
            }
        }
    }
}

private struct ProjectChangedHeader: View {
    let file: ProjectChangedFile
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            VStack(alignment: .leading, spacing: 2) {
                Text(file.path)
                    .font(.system(.footnote, design: .monospaced))
                    .foregroundStyle(Color.hmText)
                    .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                    .truncationMode(.head)
                    .accessibilityLabel(M.fileSpoken(file.path))
                if let previous = file.previousPath {
                    Text(M.projectRenamed(previous))
                        .font(.caption)
                        .foregroundStyle(Color.hmMuted)
                        .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                        .truncationMode(.head)
                }
            }
            Spacer(minLength: 8)
            if file.kind != .binary {
                DiffCounts(added: file.added, removed: file.removed)
            }
        }
        .padding(.horizontal)
        .padding(.vertical, 10)
        .background(Color.hmFill)
        .background(Color.hmPageCard)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}

private struct ProjectChangedLines<Line: View>: View {
    let file: ProjectChangedFile
    @ViewBuilder let row: (_ line: OwnerFileDiff.Line, _ number: Int, _ digits: Int) -> Line

    var body: some View {
        switch file.kind {
        case .binary: note(M.projectBinary)
        case .tooLarge: note(M.projectFileTooLarge)
        case .lines:
            let digits = String(lastLine).count
            ForEach(Array(file.hunks.enumerated()), id: \.offset) { index, hunk in
                if index > 0 {
                    Text(M.projectLine(hunk.newStart))
                        .font(.caption)
                        .foregroundStyle(Color.hmMuted)
                        .padding(.horizontal)
                        .padding(.vertical, 6)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Color.hmFill)
                }
                ForEach(Array(hunk.lines.enumerated()), id: \.offset) { _, line in
                    row(line, line.newNumber ?? line.oldNumber ?? 1, digits)
                }
            }
            Color.clear.frame(height: DesignTokens.Chat.backgroundSectionGap)
        }
    }

    private var lastLine: Int {
        file.hunks.last.map { max($0.oldStart + $0.oldLines, $0.newStart + $0.newLines) } ?? 1
    }

    private func note(_ text: String) -> some View {
        Text(text)
            .font(.subheadline)
            .foregroundStyle(Color.hmMuted)
            .padding()
    }
}

private struct ProjectLineButton: View {
    let line: OwnerFileDiff.Line
    let digits: Int
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            DiffLineRow(line: line, digits: digits, selectable: false)
                .contentShape(Rectangle())
        }
        .buttonStyle(DiffLineButtonStyle())
        .accessibilityHint(M.projectChangeHere)
    }
}

private struct DiffLineButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .overlay(configuration.isPressed ? Color.hmFill : Color.clear)
    }
}

#if os(macOS)
private struct ProjectSuggestionLine: View {
    let line: OwnerFileDiff.Line
    let digits: Int
    let spot: ProjectChangesPage.Spot
    let send: (String) -> Void
    @State private var writing = false

    var body: some View {
        ProjectLineButton(line: line, digits: digits) { writing = true }
            .popover(isPresented: $writing, arrowEdge: .bottom) {
                ProjectSuggestionBubble(spot: spot, send: send) { writing = false }
            }
    }
}

private struct ProjectSuggestionBubble: View {
    let spot: ProjectChangesPage.Spot
    let send: (String) -> Void
    let close: () -> Void
    @State private var words = ""
    @FocusState private var writing: Bool

    private var trimmed: String { words.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Mac.buttonGap) {
            Text("\(spot.path) · \(M.projectLine(spot.line))")
                .hmType(DesignTokens.TypeScale.secondary)
                .foregroundStyle(Color.hmMuted)
                .lineLimit(1)
                .truncationMode(.middle)
            TextField(M.projectChangeHere, text: $words, axis: .vertical)
                .textFieldStyle(.roundedBorder)
                .lineLimit(3...8)
                .focused($writing)
                .accessibilityIdentifier("project.suggestion")
            HStack(spacing: DesignTokens.Mac.buttonGap) {
                Spacer()
                Button(M.cancel, action: close)
                    .keyboardShortcut(.cancelAction)
                Button(M.projectSend) {
                    close()
                    send(trimmed)
                }
                .prominentButton()
                .keyboardShortcut(.return, modifiers: .command)
                .disabled(trimmed.isEmpty)
            }
        }
        .padding(DesignTokens.Mac.inspectorPadding)
        .frame(width: DesignTokens.Mac.inspectorWidth)
        .onAppear { writing = true }
    }
}
#else
private struct ProjectSuggestionSheet: View {
    let spot: ProjectChangesPage.Spot
    let send: (String) -> Void
    @State private var words = ""
    @FocusState private var writing: Bool
    @Environment(\.dismiss) private var dismiss

    private var trimmed: String { words.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        NavigationStack {
            GroupedPage(M.projectChangeHere) {
                Section {
                    TextField(M.projectChangeHere, text: $words, axis: .vertical)
                        .lineLimit(3...8)
                        .focused($writing)
                        .accessibilityIdentifier("project.suggestion")
                } header: {
                    Text("\(spot.path) · \(M.projectLine(spot.line))")
                        .textCase(nil)
                        .foregroundStyle(Color.hmMuted)
                }
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(M.cancel) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(M.projectSend) {
                        send(trimmed)
                        dismiss()
                    }
                    .disabled(trimmed.isEmpty)
                }
            }
            .onAppear { writing = true }
        }
        .presentationDetents([.medium, .large])
    }
}
#endif

struct ProjectPlacePage: View {
    let store: ProjectsStore
    let projectId: String
    let version: Int?
    let path: String
    @State private var place: ProjectPlace?
    @State private var failed = false

    var body: some View {
        Group {
            if let place {
                content(place)
            } else if failed {
                UnavailableState(M.projectLoadFailed, systemImage: "exclamationmark.triangle")
            } else {
                ProgressView()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .pageBackground()
        .notedTitle(path.split(separator: "/").last.map(String.init) ?? M.projectFiles)
        .task {
            guard place == nil else { return }
            do {
                place = try await store.place(projectId, version: version, path: path)
            } catch {
                failed = true
            }
        }
    }

    @ViewBuilder
    private func content(_ place: ProjectPlace) -> some View {
        switch place.kind {
        case .directory where place.entries.isEmpty, .missing where path.isEmpty:
            UnavailableState(M.projectFolderEmpty, systemImage: "folder")
        case .directory:
            GroupedPage {
                ForEach(place.entries) { entry in
                    PageLink {
                        ProjectPlacePage(store: store, projectId: projectId, version: version, path: ProjectPlace.child(entry.name, of: path))
                    } label: {
                        HerLinkLabel(
                            title: entry.name,
                            icon: entry.directory ? .folder : .fileText,
                            value: entry.directory ? nil : Int64(entry.sizeBytes).formatted(ByteCountFormatStyle(style: .file))
                        )
                    }
                }
            }
        case .text:
            ProjectSourceText(lines: (place.text ?? "").components(separatedBy: "\n"))
        case .binary:
            UnavailableState(M.projectBinary, systemImage: "doc")
        case .tooLarge:
            UnavailableState(M.projectFileTooLarge, systemImage: "doc")
        case .missing:
            UnavailableState(M.projectFileMissing, systemImage: "doc")
        }
    }
}

private struct ProjectSourceText: View {
    let lines: [String]

    var body: some View {
        ReadingPage {
            LazyVStack(alignment: .leading, spacing: 2) {
                ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                    Text(line.isEmpty ? " " : line)
                        .font(.system(.footnote, design: .monospaced))
                        .foregroundStyle(Color.hmText)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .textSelection(.enabled)
                }
            }
            .padding()
        }
    }
}
