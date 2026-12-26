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
        .listRowInsets(HerLayout.latestFilesInsets)
        .listRowSeparator(.hidden, edges: .top)
        #if os(iOS)
        .fileViewer($viewing)
        #endif
    }

    private func tile(_ file: OwnerFile) -> some View {
        PictureButton {
            #if os(iOS)
            viewing = viewerSession(store.latest, opening: file, store: store)
            #endif
        } label: {
            VStack(alignment: .leading, spacing: HerLayout.latestFileNameGap) {
                OwnerFilePicture(store: store, file: file)
                    .frame(height: HerLayout.latestFileHeight)
                    .pictureEdge(radius: HerLayout.latestFileRadius)
                Text(file.shownName)
                    .font(.footnote)
                    .foregroundStyle(Color.hmMuted)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity)
        }
        .accessibilityLabel(file.shownName)
        .accessibilityIdentifier("her.latestFile")
    }
}
