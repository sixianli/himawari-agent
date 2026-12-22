import HimawariCore
import HimawariDesign
import SwiftUI

struct AttachmentThumbnail: View {
    let attachment: ShownAttachment
    let side: CGFloat
    @Environment(\.chatAttachmentImage) private var load
    @Environment(\.chatFileStatus) private var status
    @State private var data: Data?
    @State private var failed = false
    @State private var zoomed = false

    var body: some View {
        let upload = PhotoUpload(status?(attachment.ref))
        Group {
            if let data, let image = Self.image(data) {
                Button { zoomed = true } label: {
                    image
                        .resizable()
                        .scaledToFill()
                        .frame(width: side, height: side)
                        .overlay { PhotoUploadVeil(upload: upload) }
                        .clipShape(RoundedRectangle(cornerRadius: DesignTokens.Chat.codeRadius, style: .continuous))
                }
                .buttonStyle(.pressable)
                .accessibilityLabel(Text(attachment.name))
                .accessibilityValue(Text(upload?.line(online: true) ?? ""))
                #if os(iOS)
                .fullScreenCover(isPresented: $zoomed) { AttachmentViewer(image: image, name: attachment.name) }
                #endif
            } else if failed || load == nil {
                Label {
                    Text(attachment.name).hmType(DesignTokens.TypeScale.secondary)
                } icon: {
                    Icon(.photo, size: DesignTokens.Chat.attachRowIcon)
                }
                .foregroundStyle(Color.hmMuted)
            } else {
                RoundedRectangle(cornerRadius: DesignTokens.Chat.codeRadius, style: .continuous)
                    .fill(Color.hmFill)
                    .frame(width: side, height: side)
            }
        }
        .task(id: attachment.ref) {
            guard let load else { return }
            if let loaded = await load(attachment.ref) { data = loaded } else { failed = true }
        }
    }

    private static func image(_ data: Data) -> Image? {
        #if canImport(UIKit)
        UIImage(data: data).map(Image.init(uiImage:))
        #elseif canImport(AppKit)
        NSImage(data: data).map(Image.init(nsImage:))
        #else
        nil
        #endif
    }
}

#if os(iOS)
struct AttachmentViewer: View {
    let image: Image
    let name: String
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            image
                .resizable()
                .scaledToFit()
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Color.hmBackground)
                .navigationTitle(name)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button(L.text("common.ok")) { dismiss() }
                    }
                }
        }
    }
}
#endif
