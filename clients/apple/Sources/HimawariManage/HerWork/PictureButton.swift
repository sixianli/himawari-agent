import HimawariCore
import HimawariDesign
import SwiftUI

struct PictureButton<Label: View>: View {
    let action: () -> Void
    @ViewBuilder let label: Label

    var body: some View {
        Button(action: action) { label }
            .buttonStyle(.pressable)
    }
}

struct OwnerFilePicture: View {
    let store: OwnerFilesStore
    let file: OwnerFile

    var body: some View {
        FilePicture(id: file.fileId, name: file.name, mediaType: file.mediaType, playsInWebView: file.kind == .web) {
            file.canOpen ? try? await store.openCopy(file) : nil
        }
    }
}
