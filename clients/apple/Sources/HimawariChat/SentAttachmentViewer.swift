import HimawariCore
import HimawariDesign
import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

extension View {
    func sentAttachmentViewer(_ attachments: [SentAttachment], opened: Binding<OpenedAttachment?>) -> some View {
        modifier(SentAttachmentViewerPresenter(attachments: attachments, opened: opened))
    }
}

private struct SentAttachmentViewerPresenter: ViewModifier {
    let attachments: [SentAttachment]
    @Binding var opened: OpenedAttachment?
    @Environment(\.chatAttachmentImage) private var load
    @Environment(\.chatFileStatus) private var status
    @Environment(\.chatOpenSentFile) private var openSent
    @Environment(\.fileViewerMarkdown) private var markdown

    func body(content: Content) -> some View {
        #if os(iOS)
        content.fullScreenCover(item: $opened) { start in viewer(start) }
        #else
        content.sheet(item: $opened) { start in viewer(start) }
        #endif
    }

    private func viewer(_ start: OpenedAttachment) -> some View {
        SentAttachmentViewer(attachments: attachments, current: start.id)
            .environment(\.chatAttachmentImage, load)
            .environment(\.chatFileStatus, status)
            .environment(\.chatOpenSentFile, openSent)
            .environment(\.fileViewerMarkdown, markdown)
    }
}

struct SentAttachmentViewer: View {
    let attachments: [SentAttachment]
    @State var current: Int
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                pages
                if attachments.count > 1 { strip }
            }
            .background(Color.hmBackground)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    Text(L.format("chat.attachment.counter", current + 1, attachments.count))
                        .hmType(DesignTokens.TypeScale.body)
                        .fontWeight(.semibold)
                        .foregroundStyle(Color.hmText)
                        .accessibilityIdentifier("chat.attachment.counter")
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(L.text("common.ok")) { dismiss() }
                }
            }
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
        }
        #if os(macOS)
        .frame(minWidth: DesignTokens.Size.bubbleMaxWidth, minHeight: DesignTokens.Size.bubbleMaxWidth)
        #endif
    }

    @ViewBuilder
    private var pages: some View {
        #if os(iOS)
        TabView(selection: $current) {
            ForEach(attachments.indices, id: \.self) { index in
                SentAttachmentPage(attachment: attachments[index], isNear: abs(index - current) <= 1)
                    .tag(index)
            }
        }
        .tabViewStyle(.page(indexDisplayMode: .never))
        #else
        SentAttachmentPage(attachment: attachments[current], isNear: true)
            .id(current)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        #endif
    }

    private var strip: some View {
        ScrollViewReader { reader in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: DesignTokens.Chat.sentStripGap) {
                    ForEach(attachments.indices, id: \.self) { index in
                        TileButton { current = index } label: {
                            SentAttachmentTile(attachment: attachments[index], side: DesignTokens.Chat.sentStripTile)
                                .overlay {
                                    RoundedRectangle(cornerRadius: DesignTokens.Chat.sentTileRadius, style: .continuous)
                                        .strokeBorder(index == current ? Color.hmText : Color.clear, lineWidth: DesignTokens.Chat.sentStripBorder)
                                }
                        }
                        .id(index)
                        .accessibilityLabel(Text(attachments[index].spoken(at: index, of: attachments.count)))
                        .accessibilityAddTraits(index == current ? .isSelected : [])
                    }
                }
                .padding(.horizontal, DesignTokens.Chat.sentPageGap)
                .padding(.vertical, DesignTokens.Chat.listMarkerGap)
            }
            .onChange(of: current) { _, index in
                withAnimation { reader.scrollTo(index, anchor: .center) }
            }
            .onAppear { reader.scrollTo(current, anchor: .center) }
        }
    }
}

struct SentAttachmentPage: View {
    let attachment: SentAttachment
    let isNear: Bool

    var body: some View {
        switch attachment {
        case let .photo(photo):
            PhotoPage(attachment: photo, isNear: isNear)
                .id(photo.ref)
        case let .place(place):
            PlacePage(place: place)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        case let .file(file):
            FilePage(attachment: file)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}

struct PhotoPage: View {
    let attachment: ShownAttachment
    let isNear: Bool
    @Environment(\.chatAttachmentImage) private var load
    @State private var photo = SentPhoto()
    @State private var attempt = 0

    private struct Request: Equatable {
        let isNear: Bool
        let attempt: Int
    }

    var body: some View {
        Group {
            switch photo.phase {
            case let .shown(picture):
                #if os(iOS)
                ZoomablePhoto(picture: picture)
                    .accessibilityLabel(Text(L.text("chat.attachment.photo")))
                #else
                Image(picture.image, scale: 1, label: Text(L.text("chat.attachment.photo")))
                    .resizable()
                    .scaledToFit()
                #endif
            case .failed:
                VStack(spacing: DesignTokens.Chat.sentPageGap) {
                    Icon(.photo, size: DesignTokens.Chat.sentPageIcon)
                        .foregroundStyle(Color.hmMuted)
                    Button(L.text("process.retry")) { attempt += 1 }
                        .buttonStyle(.bordered)
                        .accessibilityIdentifier("chat.attachment.retry")
                }
            case .loading:
                ProgressView()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task(id: Request(isNear: isNear, attempt: attempt)) {
            guard isNear else {
                photo.release()
                return
            }
            await photo.load(attachment.ref, from: load) { ImageDownsampling.picture($0) }
        }
    }
}

#if os(iOS)
struct ZoomablePhoto: UIViewRepresentable {
    let picture: DecodedPicture

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> PhotoScrollView {
        let scroll = PhotoScrollView(image: UIImage(cgImage: picture.image))
        scroll.delegate = context.coordinator
        let doubleTap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.toggleZoom(_:)))
        doubleTap.numberOfTapsRequired = 2
        scroll.addGestureRecognizer(doubleTap)
        return scroll
    }

    func updateUIView(_ scroll: PhotoScrollView, context: Context) {}

    @MainActor
    final class Coordinator: NSObject, UIScrollViewDelegate {
        func viewForZooming(in scrollView: UIScrollView) -> UIView? {
            (scrollView as? PhotoScrollView)?.photo
        }

        @objc func toggleZoom(_ tap: UITapGestureRecognizer) {
            guard let scroll = tap.view as? PhotoScrollView else { return }
            if scroll.zoomScale > scroll.minimumZoomScale {
                scroll.setZoomScale(scroll.minimumZoomScale, animated: true)
            } else {
                let point = tap.location(in: scroll.photo)
                let size = CGSize(width: scroll.bounds.width / scroll.doubleTapZoom, height: scroll.bounds.height / scroll.doubleTapZoom)
                scroll.zoom(to: CGRect(origin: CGPoint(x: point.x - size.width / 2, y: point.y - size.height / 2), size: size), animated: true)
            }
        }
    }
}

final class PhotoScrollView: UIScrollView {
    let photo: UIImageView
    let doubleTapZoom: CGFloat = 2

    init(image: UIImage?) {
        photo = UIImageView(image: image)
        super.init(frame: .zero)
        photo.contentMode = .scaleAspectFit
        minimumZoomScale = 1
        maximumZoomScale = 4
        showsVerticalScrollIndicator = false
        showsHorizontalScrollIndicator = false
        contentInsetAdjustmentBehavior = .never
        addSubview(photo)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard zoomScale == minimumZoomScale else { return }
        photo.frame = CGRect(origin: .zero, size: bounds.size)
        contentSize = bounds.size
    }
}
#endif
