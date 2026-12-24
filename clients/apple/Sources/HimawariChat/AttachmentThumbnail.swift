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

    var isPhoto: Bool {
        if case .photo = self { true } else { false }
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

    static func rows(_ attachments: [SentAttachment], largeText: Bool) -> [[Int]] {
        let tiled = largeText ? attachments.prefix(while: \.isPhoto).count : attachments.count
        let grid = stride(from: 0, to: tiled, by: columns).map { start in Array(start..<min(start + columns, tiled)) }
        return grid + (tiled..<attachments.count).map { [$0] }
    }
}

struct OpenedAttachment: Identifiable {
    let id: Int
}

struct SentAttachmentGrid: View {
    let attachments: [SentAttachment]
    let width: CGFloat
    @Environment(\.chatFileStatus) private var status
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var opened: OpenedAttachment?
    @State private var attempt = 0

    var body: some View {
        let side = SentTiles.side(forWidth: width)
        VStack(alignment: .trailing, spacing: DesignTokens.Chat.sentTileGap) {
            ForEach(SentTiles.rows(attachments, largeText: typeSize.isAccessibilitySize), id: \.self) { row in
                HStack(spacing: DesignTokens.Chat.sentTileGap) {
                    ForEach(row, id: \.self) { index in
                        TileButton { opened = OpenedAttachment(id: index) } label: {
                            SentAttachmentTile(attachment: attachments[index], side: side, rowWidth: typeSize.isAccessibilitySize ? width : nil, attempt: attempt)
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
        .onChange(of: opened == nil) { _, closed in
            if closed { attempt += 1 }
        }
    }

    private func spokenStatus(_ attachment: SentAttachment) -> String {
        switch attachment {
        case let .photo(photo): PhotoUpload(status?(photo.ref))?.line(online: true) ?? ""
        case .place: ""
        case let .file(file): SentFileStatus.line(file, status?(file.ref)) ?? ""
        }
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
    var rowWidth: CGFloat?
    var attempt = 0

    var body: some View {
        content
            .background(Color.hmBubble)
            .clipShape(RoundedRectangle(cornerRadius: DesignTokens.Chat.sentTileRadius, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: DesignTokens.Chat.sentTileRadius, style: .continuous))
    }

    @ViewBuilder
    private var content: some View {
        if let rowWidth, !attachment.isPhoto {
            row
                .padding(DesignTokens.Chat.sentPageGap)
                .frame(width: rowWidth, alignment: .leading)
                .frame(minHeight: side)
        } else {
            tile
                .frame(width: side, height: side)
        }
    }

    @ViewBuilder
    private var row: some View {
        switch attachment {
        case .photo: EmptyView()
        case let .place(place): PlaceRow(place: place, side: side)
        case let .file(file): FileRow(attachment: file)
        }
    }

    private var tile: some View {
        Group {
            switch attachment {
            case let .photo(photo):
                AttachmentPhoto(attachment: photo, side: side, attempt: attempt)
                    .id(photo.ref)
            case let .place(place):
                PlaceTile(place: place)
            case let .file(file):
                FileTile(attachment: file)
            }
        }
    }
}

struct PictureBesideWords<Picture: View, Words: View>: View {
    @ViewBuilder let picture: Picture
    @ViewBuilder let words: Words

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: DesignTokens.Chat.sentPageGap) {
                picture
                words
            }
            VStack(alignment: .leading, spacing: DesignTokens.Chat.listGap) {
                picture
                words
            }
        }
    }
}

struct AttachmentPhoto: View {
    let attachment: ShownAttachment
    let side: CGFloat
    let attempt: Int
    @Environment(\.chatAttachmentImage) private var load
    @Environment(\.chatFileStatus) private var status
    @Environment(\.displayScale) private var scale
    @State private var photo: SentPhoto

    init(attachment: ShownAttachment, side: CGFloat, attempt: Int) {
        self.attachment = attachment
        self.side = side
        self.attempt = attempt
        _photo = State(initialValue: SentPhoto(SentPhotoTiles.kept(attachment.ref, side: side)))
    }

    var body: some View {
        Color.clear
            .overlay {
                switch photo.phase {
                case let .shown(picture):
                    Image(decorative: picture.image, scale: scale)
                        .resizable()
                        .scaledToFill()
                case .failed:
                    Icon(.photo, size: DesignTokens.Chat.attachRowIcon)
                        .foregroundStyle(Color.hmMuted)
                case .loading:
                    Color.hmFill
                }
            }
            .overlay { PhotoUploadVeil(upload: PhotoUpload(status?(attachment.ref))) }
            .clipped()
            .task(id: attempt) {
                let pixels = Int((side * scale).rounded(.up))
                await photo.load(attachment.ref, from: load) { ImageDownsampling.picture($0, coveringSide: pixels) }
                if case let .shown(picture) = photo.phase { SentPhotoTiles.keep(picture, attachment.ref, side: side) }
            }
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
