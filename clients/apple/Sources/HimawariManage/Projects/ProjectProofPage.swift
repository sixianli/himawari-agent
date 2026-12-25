import HimawariCore
import HimawariDesign
import SwiftUI

struct ProjectProofPage: View {
    let store: ProjectsStore
    let projectId: String
    let check: ProjectCheckKey
    @State private var proof: ProjectProof?
    @State private var failed = false

    var body: some View {
        GroupedPage(M.projectProofTitle) {
            if let proof {
                Section {
                    Label {
                        Text(proof.text).foregroundStyle(Color.hmText)
                    } icon: {
                        RowIcon(ProjectOutcomeLook.icon(proof.outcome))
                    }
                    if let reason = proof.reason {
                        Text(reason)
                            .foregroundStyle(Color.hmText)
                            .textSelection(.enabled)
                    }
                } footer: {
                    Text(M.projectProofNote).foregroundStyle(Color.hmMuted)
                }
                ForEach(Array(proof.evidence.enumerated()), id: \.offset) { _, evidence in
                    Section {
                        ForEach(Array(evidence.images.enumerated()), id: \.offset) { _, image in
                            ProjectProofPicture(image: image)
                        }
                        if let text = evidence.text, !text.isEmpty {
                            Text(text)
                                .font(.system(.footnote, design: .monospaced))
                                .foregroundStyle(Color.hmText)
                                .textSelection(.enabled)
                        }
                    } header: {
                        Text(evidence.title).foregroundStyle(Color.hmMuted)
                    }
                }
            }
        }
        .overlay {
            if proof == nil {
                if failed {
                    ContentUnavailableView(M.projectLoadFailed, systemImage: "exclamationmark.triangle")
                } else {
                    ProgressView()
                }
            }
        }
        .task {
            do {
                proof = try await store.proof(projectId, check: check)
            } catch {
                failed = true
            }
        }
    }
}

private struct ProjectProofPicture: View {
    let image: ProjectProof.Picture

    var body: some View {
        let picture = DataPicture(data: image.data)
        if picture.isReadable {
            picture
                .frame(maxWidth: .infinity)
                .listRowInsets(EdgeInsets())
        }
    }
}
