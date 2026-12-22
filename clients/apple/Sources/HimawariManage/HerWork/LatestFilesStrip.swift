import HimawariCore
import HimawariDesign
import SwiftUI

struct LatestFilesStrip: View {
    let store: OwnerFilesStore
    #if os(iOS)
    @State private var viewing: FileViewerSession?
    #endif

    var body: some View {
        HStack(alignment: .top, spacing: HerLayout.latestFileGap) {
            ForEach(0..<OwnerFilesStore.latestShown, id: \.self) { index in
                if store.latest.indices.contains(index) {
                    tile(store.latest[index])
                } else {
                    Color.clear.frame(maxWidth: .infinity, maxHeight: .zero)
                }
            }
        }
        .padding(.leading, HerLayout.latestFilesLeading)
        .frame(minHeight: HerLayout.latestFileHeight, alignment: .top)
        .listRowSeparator(.hidden, edges: .top)
        #if os(iOS)
        .fileViewer($viewing)
        #endif
    }

    private func tile(_ file: OwnerFile) -> some View {
        Button {
            #if os(iOS)
            viewing = viewerSession(store.latest, opening: file, store: store)
            #endif
        } label: {
            VStack(alignment: .leading, spacing: HerLayout.latestFileNameGap) {
                FilePicture(id: file.fileId, name: file.name, mediaType: file.mediaType, playsInWebView: file.kind == .web) {
                    try? await store.openCopy(file)
                }
                .frame(height: HerLayout.latestFileHeight)
                .clipShape(RoundedRectangle(cornerRadius: HerLayout.latestFileRadius, style: .continuous))
                Text(file.name)
                    .font(.footnote)
                    .foregroundStyle(Color.hmMuted)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity)
        }
        .buttonStyle(.pressable)
        .accessibilityLabel(file.name)
        .accessibilityIdentifier("her.latestFile")
    }
}
