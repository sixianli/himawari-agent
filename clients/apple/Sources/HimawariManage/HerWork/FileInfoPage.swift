import HimawariCore
import HimawariDesign
import SwiftUI

public extension EnvironmentValues {
    @Entry var findsFileInChat: (@MainActor (OwnerFile) -> (() -> Void)?)? = nil
}

struct FileInfoPage: View {
    let store: OwnerFilesStore
    let file: OwnerFile
    @Environment(\.findsFileInChat) private var findsInChat
    @State private var preparing = false
    @State private var failed = false
    @State private var pdfFailedOriginal: URL?

    var body: some View {
        GroupedPage(M.fileInfo) {
            Section {
                VStack(alignment: .leading, spacing: PageLayout.captionGap) {
                    Text(M.fileName)
                        .font(.subheadline)
                        .foregroundStyle(Color.hmMuted)
                    Text(file.name)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityElement(children: .combine)
                LabeledContent(M.fileMaker, value: M.fileMaker(file.origin))
                LabeledContent(M.fileUpdated, value: SystemDate.dayAndTime(file.createdAt))
            }
            if file.version > 1 || shownInChat != nil {
                Section {
                    if file.version > 1 {
                        NavigationLink {
                            FileVersionsPage(store: store, file: file)
                        } label: {
                            LabeledContent(M.fileVersionsAndChanges, value: M.fileVersion(file.version))
                        }
                    }
                    if let shownInChat {
                        Button(M.filesFindInChat, action: shownInChat)
                    }
                }
            }
            if file.canOpen {
                Section {
                    FileShareControl(file: file) { share(as: $0) } label: {
                        HStack {
                            Text(M.filesShare)
                            Spacer(minLength: 0)
                            if preparing { ProgressView() }
                        }
                    }
                    .disabled(preparing)
                }
            }
        }
        .documentPDFFailure($pdfFailedOriginal)
        .alert(M.filesOpenFailed, isPresented: $failed) {}
    }

    private var shownInChat: (() -> Void)? { findsInChat?(file) }

    private func share(as format: DocumentShareFormat) {
        preparing = true
        Task {
            defer { preparing = false }
            guard let url = try? await store.openCopy(file) else {
                failed = true
                return
            }
            do {
                SystemShare.present([try await DocumentPDF.shareable(url, name: file.name, kind: file.viewKind, as: format)])
            } catch {
                pdfFailedOriginal = url
            }
        }
    }
}

struct FileShareControl<Content: View>: View {
    let file: OwnerFile
    let share: (DocumentShareFormat) -> Void
    @ViewBuilder let label: Content

    var body: some View {
        if file.viewKind.sharesAsPDF {
            Menu {
                DocumentShareChoices(name: file.name, choose: share)
            } label: {
                label
            }
        } else {
            Button {
                share(.original)
            } label: {
                label
            }
        }
    }
}

extension OwnerFile {
    var viewKind: FileViewKind {
        FileViewKind.classify(name: name, mediaType: mediaType, ownerKind: kind)
    }
}
