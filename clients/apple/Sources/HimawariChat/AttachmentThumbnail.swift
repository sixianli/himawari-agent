import HimawariCore
import HimawariDesign
import SwiftUI

enum SentAttachment: Equatable {
    case photo(ShownAttachment)
    case place(SharedPlace)
    case file(ShownAttachment)

    static func all(in text: String) -> [SentAttachment] {
        let shown = MessageAttachments.shown(text).attachments
        let photos = shown.filter(\.isPhoto).map(SentAttachment.photo)
        let places = MessageAttachments.places(text).map(SentAttachment.place)
        let files = shown.filter { !$0.isPhoto }.map(SentAttachment.file)
        return photos + places + files
    }

    var spokenKind: String {
        switch self {
        case .photo: L.text("chat.attachment.photo")
        case .place: L.text("place.title")
        case let .file(file): file.name
        }
    }

    func spoken(at index: Int, of count: Int) -> String {
        L.format("chat.attachment.spoken", spokenKind, index + 1, count)
    }
}

extension ShownAttachment {
    var isPhoto: Bool { kind == .image && !ref.isEmpty }
}

enum SentTiles {
    static var columns: Int { Int(DesignTokens.Chat.sentTileColumns) }

    static func side(forWidth width: CGFloat) -> CGFloat {
        let count = CGFloat(Self.columns)
        return max(0, (width - (count - 1) * DesignTokens.Chat.sentTileGap) / count)
    }

    static func rows(count: Int) -> [[Int]] {
        stride(from: 0, to: count, by: columns).map { start in Array(start..<min(start + columns, count)) }
    }
}

struct OpenedAttachment: Identifiable {
    let id: Int
}

struct SentAttachmentGrid: View {
    let attachments: [SentAttachment]
    let width: CGFloat
    @Environment(\.chatFileStatus) private var status
    @State private var opened: OpenedAttachment?

    var body: some View {
        let side = SentTiles.side(forWidth: width)
        VStack(alignment: .trailing, spacing: DesignTokens.Chat.sentTileGap) {
            ForEach(SentTiles.rows(count: attachments.count), id: \.self) { row in
                HStack(spacing: DesignTokens.Chat.sentTileGap) {
                    ForEach(row, id: \.self) { index in
                        TileButton { opened = OpenedAttachment(id: index) } label: {
                            SentAttachmentTile(attachment: attachments[index], side: side)
                        }
                        .accessibilityLabel(Text(attachments[index].spoken(at: index, of: attachments.count)))
                        .accessibilityValue(Text(spokenStatus(attachments[index])))
                        .accessibilityIdentifier("chat.attachment.tile")
                    }
                }
            }
        }
        .frame(maxWidth: width, alignment: .trailing)
        .sentAttachmentViewer(attachments, opened: $opened)
    }

    private func spokenStatus(_ attachment: SentAttachment) -> String {
        guard case let .file(file) = attachment else { return "" }
        return SentFileStatus.line(file, status?(file.ref)) ?? ""
    }
}

struct TileButton<Label: View>: View {
    let action: () -> Void
    @ViewBuilder let label: () -> Label

    var body: some View {
        Button(action: action, label: label)
            .buttonStyle(.pressable)
    }
}

struct SentAttachmentTile: View {
    let attachment: SentAttachment
    let side: CGFloat

    var body: some View {
        Group {
            switch attachment {
            case let .photo(photo):
                AttachmentPhoto(attachment: photo, contentMode: .fill)
            case let .place(place):
                PlaceTile(place: place)
            case let .file(file):
                FileTile(attachment: file)
            }
        }
        .frame(width: side, height: side)
        .background(Color.hmBubble)
        .clipShape(RoundedRectangle(cornerRadius: DesignTokens.Chat.sentTileRadius, style: .continuous))
        .contentShape(RoundedRectangle(cornerRadius: DesignTokens.Chat.sentTileRadius, style: .continuous))
    }
}

struct AttachmentPhoto: View {
    let attachment: ShownAttachment
    let contentMode: ContentMode
    @Environment(\.chatAttachmentImage) private var load
    @State private var data: Data?
    @State private var failed = false

    var body: some View {
        Color.clear
            .overlay {
                if let data, let image = Self.image(data) {
                    image
                        .resizable()
                        .aspectRatio(contentMode: contentMode)
                } else if failed || load == nil {
                    Icon(.photo, size: DesignTokens.Chat.attachRowIcon)
                        .foregroundStyle(Color.hmMuted)
                } else {
                    Color.hmFill
                }
            }
            .clipped()
            .task(id: attachment.ref) {
                guard let load else { return }
                if let loaded = await load(attachment.ref) { data = loaded } else { failed = true }
            }
    }

    static func image(_ data: Data) -> Image? {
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
