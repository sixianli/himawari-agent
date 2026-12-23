import HimawariCore
import HimawariDesign
import SwiftUI

struct ComposerAttachments: View {
    let attachments: [ChatAttachment]
    let side: CGFloat
    let tapped: () -> Void
    let remove: (String) -> Void

    private static let previewQuality = 0.8
    @Environment(\.displayScale) private var displayScale

    private var contentWidth: CGFloat {
        let count = CGFloat(attachments.count)
        return count * side + (count - 1) * DesignTokens.Chat.inputTileGap + 2 * DesignTokens.Chat.inputTileInset
    }

    var body: some View {
        let pixels = Int(side * displayScale * 2)
        let quality = Self.previewQuality
        ScrollView(.horizontal) {
            HStack(spacing: DesignTokens.Chat.inputTileGap) {
                ForEach(attachments) { attachment in
                    SentAttachmentTile(attachment: attachment.asSent, side: side)
                        .allowsHitTesting(false)
                        .overlay(alignment: .topTrailing) { removeButton(attachment) }
                }
            }
            .padding(.horizontal, DesignTokens.Chat.inputTileInset)
            .containerRelativeFrame(.horizontal, alignment: .leading) { width, _ in max(width, contentWidth) }
            .background {
                Color.clear
                    .contentShape(Rectangle())
                    .onTapGesture(perform: tapped)
                    .accessibilityHidden(true)
            }
        }
        .scrollIndicators(.hidden)
        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        .padding(.top, DesignTokens.Chat.inputTileInset)
        .environment(\.chatAttachmentImage, { ref in
            guard case let .image(data, _, _)? = attachments.first(where: { $0.id == ref })?.content else { return nil }
            return await Task.detached { ImageDownsampling.jpeg(data, maxPixels: pixels, quality: quality) }.value
        })
        .accessibilityIdentifier("chat.composer.attachments")
    }

    private func removeButton(_ attachment: ChatAttachment) -> some View {
        Button { remove(attachment.id) } label: {
            Icon(.x, size: DesignTokens.Chat.inputTileRemoveIcon)
        }
        .buttonStyle(DotButtonStyle(
            look: .solid,
            dot: DesignTokens.Chat.inputTileRemove,
            target: DesignTokens.Size.minTapTarget,
            inset: DesignTokens.Chat.inputTileRemoveInset,
            alignment: .topTrailing
        ))
        .accessibilityLabel(Text(L.format("attach.remove", attachment.name)))
    }
}

extension ChatAttachment {
    var asSent: SentAttachment {
        switch content {
        case .image: .photo(ShownAttachment(name: name, kind: .image, ref: id))
        case .file: .file(ShownAttachment(name: name, kind: .file))
        case let .place(place): .place(place)
        }
    }
}
