import HimawariCore
import HimawariDesign
import SwiftUI
#if os(macOS)
import QuickLook
#endif

struct HeldDeletionCard: View {
    var place = ConsentPlace.page
    let model: DeviceActionsModel
    let approval: PendingApproval
    let store: OwnerFilesStore
    let open: () -> Void

    var body: some View {
        ConsentFrame(place: place, notice: model.notices[approval.id]?.text) {
            Button(action: open) {
                ConsentHeading(title: approval.title, lines: [], origin: approval.display?.origin?.chatApp.map { L.format("approval.asked.in", $0) })
            }
            .buttonStyle(.pressable)
            .accessibilityHint(Text(L.text("approval.open")))
            .accessibilityIdentifier("approval.deletion.title")
        } extra: {
            HeldDeletionFiles(store: store, approval: approval, answering: true)
        } answers: {
            HeldDeletionAnswers(model: model, approval: approval, store: store)
        }
    }
}

struct HeldDeletionFiles: View {
    let store: OwnerFilesStore
    let approval: PendingApproval
    let answering: Bool
    #if os(iOS)
    @State private var viewing: FileViewerSession?
    #else
    @State private var viewing: URL?
    #endif

    var body: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Size.rowGap) {
            if let deletion = store.deletion(approvalId: approval.id) {
                if answering, let recovery = deletion.recovery {
                    words(M.heldRecovery(recovery))
                        .accessibilityIdentifier("approval.deletion.recovery")
                }
                ForEach(deletion.files) { file in
                    row(file, in: deletion)
                }
            } else if let body = approval.display?.bodyPreview {
                words(body)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task(id: "\(approval.id)|\(approval.revision)|\(approval.status)") { await store.readDeletion(approvalId: approval.id) }
        #if os(iOS)
        .fileViewer($viewing)
        #else
        .quickLookPreview($viewing)
        #endif
    }

    private func words(_ text: String) -> some View {
        Text(text)
            .hmType(DesignTokens.TypeScale.secondary)
            .foregroundStyle(Color.hmMuted)
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func row(_ file: HeldFile, in deletion: HeldDeletion) -> some View {
        let goes = !deletion.kept.contains(file.path)
        return HStack(spacing: DesignTokens.Size.rowGap) {
            Button {
                show(file, among: deletion.files)
            } label: {
                picture(file)
            }
            .buttonStyle(.pressable)
            .disabled(file.current?.canOpen != true)
            .accessibilityLabel(Text(M.heldView(file.name)))
            .accessibilityIdentifier("approval.deletion.view")
            if answering, file.waiting {
                Button {
                    store.toggleKept(file.path, approvalId: approval.id)
                } label: {
                    HStack(spacing: DesignTokens.Size.rowGap) {
                        about(file, goes ? file.current.map(M.heldFrom) : M.heldKept)
                        PickCircle(picked: goes)
                    }
                    .frame(minHeight: DesignTokens.Size.minTapTarget)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.pressable)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text(M.heldDeleteFile(file.name)))
                .accessibilityValue(Text((goes ? file.current.map(M.heldFrom) : M.heldKept) ?? ""))
                .accessibilityAddTraits(goes ? [.isButton, .isSelected] : .isButton)
                .accessibilityIdentifier("approval.deletion.pick")
            } else {
                about(file, M.heldFileState(file))
                    .accessibilityElement(children: .combine)
            }
        }
    }

    private func about(_ file: HeldFile, _ detail: String?) -> some View {
        VStack(alignment: .leading, spacing: DesignTokens.Size.textGap) {
            Text(file.name)
                .foregroundStyle(Color.hmText)
                .lineLimit(2)
                .truncationMode(.middle)
            if let detail {
                Text(detail)
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(Color.hmMuted)
            }
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder
    private func picture(_ file: HeldFile) -> some View {
        if let current = file.current {
            OwnerFilePicture(store: store, file: current)
                .frame(width: PageLayout.fileThumbnail, height: PageLayout.fileThumbnail)
                .pictureEdge(radius: PageLayout.fileThumbnailRadius)
        } else {
            FileTypeTile(name: file.name, mimeType: nil)
        }
    }

    private func show(_ file: HeldFile, among files: [HeldFile]) {
        guard let current = file.current else { return }
        #if os(iOS)
        viewing = viewerSession(files.compactMap(\.current).filter(\.canOpen), opening: current, store: store)
        #else
        Task { viewing = try? await store.openCopy(current) }
        #endif
    }
}

struct HeldDeletionAnswers: View {
    let model: DeviceActionsModel
    let approval: PendingApproval
    let store: OwnerFilesStore
    var answered: () -> Void = {}

    var body: some View {
        let deletion = store.deletion(approvalId: approval.id)
        let count = deletion?.going.count
        ButtonPair {
            Button(role: .destructive) {
                answer(true, keeping: deletion?.keptPaths ?? [])
            } label: {
                Text(words(count))
                    .fontWeight(.semibold)
                    .foregroundStyle(count == 0 ? Color.hmMuted : Color.hmDangerOnGlass)
            }
            .disabled(count == 0)
            .accessibilityIdentifier("approval.deletion.delete")
        } other: {
            Button {
                answer(false)
            } label: {
                Text(M.heldKeepAll).foregroundStyle(Color.hmText)
            }
            .accessibilityIdentifier("approval.deletion.keep")
        }
        .buttonStyle(.bordered)
        .buttonBorderShape(.capsule)
        .disabled(model.busy.contains(approval.id))
    }

    private func words(_ count: Int?) -> String {
        guard let count else { return ApprovalWords.confirm(approval) }
        return count == 0 ? M.heldNonePicked : M.heldDelete(count)
    }

    private func answer(_ approved: Bool, keeping kept: [String] = []) {
        Task {
            if await model.respond(approval, approved: approved, keeping: kept) { answered() }
        }
    }
}
