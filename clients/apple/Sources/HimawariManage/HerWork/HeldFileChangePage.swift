import HimawariCore
import HimawariDesign
import QuickLook
import SwiftUI

public extension EnvironmentValues {
    @Entry var heldFileStore: OwnerFilesStore? = nil
}

public extension PendingApproval {
    static let fileApplyCapabilityRef = "workspace.file.apply"

    var changesFile: Bool { intent.capabilityRef == Self.fileApplyCapabilityRef }
}

struct HeldFileChangeLink: View {
    let store: OwnerFilesStore
    let approvalId: String
    @State private var change: HeldFileChange?
    @State private var showing = false

    var body: some View {
        Button {
            showing = true
        } label: {
            HStack(spacing: 8) {
                Text(M.heldViewChanges)
                    .font(.subheadline)
                    .foregroundStyle(Color.hmText)
                Spacer(minLength: 0)
                if let change {
                    HeldFileChangeCounts(change: change)
                }
            }
            .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.minTapTarget)
            .contentShape(Rectangle())
        }
        .buttonStyle(.bordered)
        .tint(Color.hmText)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("approval.heldFile.changes")
        .task(id: approvalId) {
            guard change == nil else { return }
            change = try? await store.heldChange(approvalId: approvalId)
        }
        .sheet(isPresented: $showing) {
            NavigationStack {
                HeldFileChangePage(store: store, approvalId: approvalId)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button(M.close) { showing = false }
                        }
                    }
            }
        }
    }
}

struct HeldFileChangeCounts: View {
    let change: HeldFileChange

    var body: some View {
        if change.kind == .lines {
            if change.change == .deleted {
                Text(M.heldWholeFile(change.removed))
                    .font(.subheadline.monospacedDigit())
                    .foregroundStyle(DiffPalette.removedText)
                    .accessibilityLabel(M.heldWholeFileSpoken(change.removed))
            } else {
                DiffCounts(added: change.added, removed: change.removed)
            }
        }
    }
}

struct HeldFileChangePage: View {
    let store: OwnerFilesStore
    let approvalId: String
    @State private var change: HeldFileChange?
    @State private var failed = false
    @State private var expanded: Set<Int> = []
    @State private var beforeLines: [String]?
    @State private var opening: URL?

    var body: some View {
        content
            .navigationTitle(change?.current?.name ?? "")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .principal) {
                    if let change {
                        VStack(spacing: 0) {
                            Text(change.current?.name ?? "")
                                .font(.headline)
                                .lineLimit(1)
                                .truncationMode(.middle)
                            Text(M.heldState(change))
                                .font(.caption)
                                .foregroundStyle(Color.hmMuted)
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
            }
            .quickLookPreview($opening)
            .task(id: approvalId) {
                do {
                    change = try await store.heldChange(approvalId: approvalId)
                } catch {
                    failed = true
                }
            }
    }

    @ViewBuilder
    private var content: some View {
        if let change {
            switch change.kind {
            case .lines:
                DiffLinesList(
                    rows: change.rows(expanded: expanded, beforeLines: beforeLines),
                    lineCount: max(change.beforeLineCount, change.afterLineCount),
                    added: change.added,
                    removed: change.removed,
                    counts: change.change == .deleted ? AnyView(HeldFileChangeCounts(change: change)) : nil
                ) { id in
                    Task { await expand(id, change: change) }
                }
            case .sideBySide: unavailable(change, title: M.diffNoLines)
            case .tooLarge: unavailable(change, title: M.diffTooLarge)
            case .unavailable: unavailable(change, title: M.diffUnavailable)
            }
        } else if failed {
            ContentUnavailableView(M.diffLoadFailed, systemImage: "exclamationmark.triangle")
                .frame(maxHeight: .infinity)
        } else {
            ProgressView()
                .frame(maxHeight: .infinity)
        }
    }

    private func expand(_ id: Int, change: HeldFileChange) async {
        if beforeLines == nil {
            guard let current = change.current, let data = try? await store.content(of: current) else { return }
            beforeLines = OwnerFileDiff.lines(of: String(decoding: data, as: UTF8.self), count: change.beforeLineCount)
        }
        expanded.insert(id)
    }

    private func unavailable(_ change: HeldFileChange, title: String) -> some View {
        VStack(spacing: 16) {
            ContentUnavailableView(title, systemImage: "doc.text.magnifyingglass")
            if let current = change.current, current.canOpen {
                Button(M.heldOpenCurrent) {
                    Task { opening = try? await store.openCopy(current) }
                }
                .buttonStyle(.bordered)
            }
        }
        .frame(maxHeight: .infinity)
    }
}
