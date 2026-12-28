import HimawariCore
import SwiftUI

#if os(iOS)
import AVKit
import PDFKit
import QuickLook
import UIKit

enum FileTextPhase {
    case ready(FileTextPreview.Result)
    case empty
    case unreadable
}

enum FileTextReader {
    static func read(_ url: URL, limit: Int = FileViewKind.textPreviewLimitBytes) async -> FileTextPhase {
        await Task.detached(priority: .userInitiated) {
            guard let handle = try? FileHandle(forReadingFrom: url) else { return FileTextPhase.unreadable }
            defer { try? handle.close() }
            let total = (try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? Int) ?? 0
            guard let data = try? handle.read(upToCount: limit) else { return FileTextPhase.unreadable }
            if data.isEmpty { return FileTextPhase.empty }
            guard let result = FileTextPreview.read(data, totalBytes: max(total, data.count), limit: limit) else {
                return FileTextPhase.unreadable
            }
            return FileTextPhase.ready(result)
        }.value
    }
}

struct FileViewerPage: View {
    enum Phase {
        case loading
        case failed
        case deleted
        case empty
        case ready(URL)
    }

    let item: FileViewerItem
    let showsSource: Bool
    let isCurrent: Bool
    let opensSystemPreview: Bool
    let find: FileFindHandle
    let opener: OpenInHandle
    let toggleChrome: () -> Void
    let loaded: (URL) -> Void

    @State private var phase = Phase.loading
    @State private var attempt = 0

    var body: some View {
        content
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .task(id: attempt) { await load() }
    }

    @ViewBuilder
    private var content: some View {
        switch phase {
        case .loading:
            ProgressView {
                Text(FileViewerText.text("loading"))
            }
            .controlSize(.large)
        case .failed:
            ContentUnavailableView {
                Label(FileViewerText.text("failed"), systemImage: "exclamationmark.triangle")
            } description: {
                Text(FileViewerText.text("failedDetail"))
                    .foregroundStyle(Color.hmMuted)
            } actions: {
                Button(FileViewerText.text("retry")) { attempt += 1 }
                    .prominentButton(.bordered)
            }
        case .deleted:
            ContentUnavailableView(
                FileViewerText.text("deleted"),
                systemImage: "trash",
                description: Text(FileViewerText.text("deletedDetail")).foregroundStyle(Color.hmMuted)
            )
        case .empty:
            ContentUnavailableView(
                FileViewerText.text("empty"),
                systemImage: "doc",
                description: Text(FileViewerText.text("emptyDetail")).foregroundStyle(Color.hmMuted)
            )
        case let .ready(url):
            FileViewerContent(
                item: item,
                url: url,
                showsSource: showsSource,
                isCurrent: isCurrent,
                opensSystemPreview: opensSystemPreview,
                find: find,
                opener: opener,
                toggleChrome: toggleChrome
            )
        }
    }

    private func load() async {
        if item.deleted {
            phase = .deleted
            return
        }
        phase = .loading
        do {
            let url = try await item.load()
            if let size = (try? FileManager.default.attributesOfItem(atPath: url.path)[.size]) as? Int, size == 0 {
                phase = .empty
                return
            }
            phase = .ready(url)
            loaded(url)
        } catch {
            if !Task.isCancelled { phase = .failed }
        }
    }
}

struct FileViewerContent: View {
    let item: FileViewerItem
    let url: URL
    let showsSource: Bool
    let isCurrent: Bool
    let opensSystemPreview: Bool
    let find: FileFindHandle
    let opener: OpenInHandle
    let toggleChrome: () -> Void

    @Environment(\.fileViewerMarkdown) private var markdown

    var body: some View {
        switch item.kind {
        case .markdown:
            FileTextBody(url: url, opener: opener) { result in
                if showsSource {
                    SourceTextView(text: result.text, id: item.id, find: find)
                } else {
                    markdownPage(result.text)
                }
            }
        case .html:
            if showsSource {
                FileTextBody(url: url, opener: opener) { result in
                    SourceTextView(text: result.text, id: item.id, find: find)
                }
            } else {
                LocalWebView(url: url, find: find, findID: item.id)
                    .ignoresSafeArea(edges: .bottom)
            }
        case .text:
            FileTextBody(url: url, opener: opener) { result in
                SourceTextView(text: result.text, id: item.id, find: find)
            }
        case .json:
            FileTextBody(url: url, opener: opener) { result in
                FileJSONPage(result: result, id: item.id, showsSource: showsSource, find: find)
            }
        case .csv:
            FileTextBody(url: url, opener: opener) { result in
                CSVTableView(rows: CSVRows.parse(result.text))
            }
        case .image:
            FileImagePage(url: url, toggleChrome: toggleChrome)
        case .pdf:
            FilePDFPage(url: url, id: item.id, find: find, toggleChrome: toggleChrome)
        case .audio, .video:
            FileMediaPage(url: url, isCurrent: isCurrent, isVideo: item.kind == .video)
        case .system:
            FileSystemPage(item: item, url: url, opensOnAppear: opensSystemPreview)
        }
    }

    private func markdownPage(_ source: String) -> some View {
        ScrollView {
            Group {
                if let markdown {
                    markdown(source)
                } else {
                    Text(source)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding()
            .textSelection(.enabled)
        }
    }
}

private struct FileJSONPage: View {
    private struct Layout {
        let source: String
        let isJSON: Bool
    }

    let result: FileTextPreview.Result
    let id: String
    let showsSource: Bool
    let find: FileFindHandle
    @State private var layout: Layout?

    var body: some View {
        if let layout {
            if layout.isJSON, !showsSource {
                GroupedPage {
                    ContentSections(nil, text: whole, alwaysOffersRaw: true)
                }
            } else {
                SourceTextView(text: layout.source, id: id, find: find)
            }
        } else {
            ProgressView()
                .controlSize(.large)
                .task { await lay() }
        }
    }

    private var whole: String { result.truncated ? result.text + JSONNode.cutMark : result.text }

    private func lay() async {
        let text = result.text, whole = whole
        layout = await Task.detached(priority: .userInitiated) {
            Layout(source: JSONNode.laidOut(text) ?? text, isJSON: JSONNode.document(whole) != nil)
        }.value
    }
}

struct FileTextBody<Content: View>: View {
    let url: URL
    let opener: OpenInHandle
    @ViewBuilder let content: (FileTextPreview.Result) -> Content

    @State private var phase: FileTextPhase?

    var body: some View {
        Group {
            switch phase {
            case nil:
                ProgressView().controlSize(.large)
            case .empty:
                ContentUnavailableView(
                    FileViewerText.text("empty"),
                    systemImage: "doc",
                    description: Text(FileViewerText.text("emptyDetail")).foregroundStyle(Color.hmMuted)
                )
            case .unreadable:
                ContentUnavailableView {
                    Label(FileViewerText.text("unreadable"), systemImage: "doc.questionmark")
                } description: {
                    Text(FileViewerText.text("unreadableDetail"))
                        .foregroundStyle(Color.hmMuted)
                } actions: {
                    Button(FileViewerText.text("openElsewhere")) { opener.present(url) }
                        .prominentButton(.bordered)
                }
            case let .ready(result):
                content(result)
                    .safeAreaInset(edge: .bottom, spacing: 0) {
                        if result.truncated { truncatedNote(result).pinnedBar("file.truncated") }
                    }
            }
        }
        .task(id: url) { phase = await FileTextReader.read(url) }
    }

    private func truncatedNote(_ result: FileTextPreview.Result) -> some View {
        VStack(spacing: 6) {
            Text(FileViewerText.format("tooLarge", FileViewerText.size(result.shownBytes), FileViewerText.size(result.remainingBytes)))
                .font(.footnote)
                .multilineTextAlignment(.center)
            Button(FileViewerText.text("openElsewhere")) { opener.present(url) }
                .buttonStyle(.bordered)
        }
        .padding()
        .frame(maxWidth: .infinity)
        .background(.bar)
    }
}

struct SourceTextView: UIViewRepresentable {
    let text: String
    let id: String
    let find: FileFindHandle

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.isEditable = false
        view.isFindInteractionEnabled = true
        view.alwaysBounceVertical = true
        view.backgroundColor = .clear
        view.textColor = .label
        view.adjustsFontForContentSizeCategory = true
        view.font = UIFontMetrics(forTextStyle: .footnote).scaledFont(for: .monospacedSystemFont(ofSize: 13, weight: .regular))
        view.textContainerInset = UIEdgeInsets(top: 12, left: 12, bottom: 12, right: 12)
        view.text = text
        find.register(id) { [weak view] in presentFind(view?.findInteraction) }
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        if view.text != text { view.text = text }
        find.register(id) { [weak view] in presentFind(view?.findInteraction) }
    }
}

struct TableCellPosition: Hashable {
    let row: Int
    let column: Int
}

struct CSVTableView: View {
    let rows: [[String]]
    @State private var opened: TableCellPosition?

    private var columnWidths: [CGFloat] {
        let count = rows.map(\.count).max() ?? 0
        return (0..<count).map { column in
            let longest = rows.prefix(200).map { $0.indices.contains(column) ? $0[column].count : 0 }.max() ?? 0
            return CGFloat(min(max(longest, 4), 32)) * 9 + 24
        }
    }

    var body: some View {
        let widths = columnWidths
        ScrollView([.horizontal, .vertical]) {
            LazyVStack(alignment: .leading, spacing: 0, pinnedViews: .sectionHeaders) {
                Section {
                    ForEach(Array(rows.dropFirst().enumerated()), id: \.offset) { index, row in
                        line(row, widths: widths, header: false, at: index + 1)
                        Divider()
                    }
                } header: {
                    if let head = rows.first {
                        VStack(spacing: 0) {
                            line(head, widths: widths, header: true, at: 0)
                            Divider()
                        }
                        .background(.bar)
                    }
                }
            }
        }
    }

    private func line(_ row: [String], widths: [CGFloat], header: Bool, at index: Int) -> some View {
        HStack(alignment: .top, spacing: 0) {
            ForEach(Array(widths.enumerated()), id: \.offset) { column, width in
                let text = row.indices.contains(column) ? row[column] : ""
                let cell = TableCellPosition(row: index, column: column)
                Button { opened = cell } label: {
                    Text(text)
                        .font(header ? .subheadline.bold() : .subheadline)
                        .foregroundStyle(Color.primary)
                        .lineLimit(3)
                        .multilineTextAlignment(.leading)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .frame(width: width, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(text.isEmpty)
                .accessibilityLabel(Text(text))
                .popover(isPresented: Binding(get: { opened == cell }, set: { if !$0 { opened = nil } })) {
                    ScrollView {
                        Text(text)
                            .font(.body)
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding()
                    }
                    .frame(minWidth: width, idealWidth: max(width, 320), maxHeight: 480)
                    .presentationCompactAdaptation(.popover)
                }
            }
        }
    }
}

struct FileImagePage: View {
    let url: URL
    let toggleChrome: () -> Void

    @State private var image: UIImage?
    @State private var failed = false

    var body: some View {
        ZStack {
            Color.black
            if let image {
                ZoomableImageView(image: image, onTap: toggleChrome)
                    .ignoresSafeArea()
            } else if failed {
                ContentUnavailableView(FileViewerText.text("failed"), systemImage: "photo")
                    .environment(\.colorScheme, .dark)
            } else {
                ProgressView().controlSize(.large).tint(.white)
            }
        }
        .task(id: url) {
            let loaded = await Task.detached { Self.downsampled(url) }.value
            image = loaded
            failed = loaded == nil
        }
    }

    nonisolated static func downsampled(_ url: URL) -> UIImage? {
        let options: [CFString: Any] = [kCGImageSourceShouldCache: false]
        guard let source = CGImageSourceCreateWithURL(url as CFURL, options as CFDictionary) else { return nil }
        let thumbnail: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: 4096,
        ]
        guard let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, thumbnail as CFDictionary) else { return nil }
        return UIImage(cgImage: cgImage)
    }
}

final class ZoomScrollView: UIScrollView {
    let imageView = UIImageView()
    private var fittedBounds = CGSize.zero

    func show(_ image: UIImage) {
        imageView.image = image
        imageView.frame = CGRect(origin: .zero, size: image.size)
        contentSize = image.size
        fittedBounds = .zero
        setNeedsLayout()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard let image = imageView.image, bounds.width > 0, bounds.height > 0 else { return }
        if fittedBounds != bounds.size {
            fittedBounds = bounds.size
            let fit = min(bounds.width / image.size.width, bounds.height / image.size.height)
            minimumZoomScale = fit
            maximumZoomScale = max(fit * 6, 1)
            zoomScale = fit
        }
        var frame = imageView.frame
        frame.origin.x = frame.width < bounds.width ? (bounds.width - frame.width) / 2 : 0
        frame.origin.y = frame.height < bounds.height ? (bounds.height - frame.height) / 2 : 0
        imageView.frame = frame
    }
}

struct ZoomableImageView: UIViewRepresentable {
    let image: UIImage
    let onTap: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onTap: onTap) }

    func makeUIView(context: Context) -> ZoomScrollView {
        let view = ZoomScrollView()
        view.delegate = context.coordinator
        view.showsVerticalScrollIndicator = false
        view.showsHorizontalScrollIndicator = false
        view.contentInsetAdjustmentBehavior = .never
        view.addSubview(view.imageView)
        let doubleTap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.doubleTapped(_:)))
        doubleTap.numberOfTapsRequired = 2
        let singleTap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.tapped))
        singleTap.require(toFail: doubleTap)
        view.addGestureRecognizer(doubleTap)
        view.addGestureRecognizer(singleTap)
        view.show(image)
        return view
    }

    func updateUIView(_ view: ZoomScrollView, context: Context) {
        context.coordinator.onTap = onTap
    }

    final class Coordinator: NSObject, UIScrollViewDelegate {
        var onTap: () -> Void

        init(onTap: @escaping () -> Void) {
            self.onTap = onTap
        }

        func viewForZooming(in scrollView: UIScrollView) -> UIView? {
            (scrollView as? ZoomScrollView)?.imageView
        }

        func scrollViewDidZoom(_ scrollView: UIScrollView) {
            scrollView.setNeedsLayout()
        }

        @objc func tapped() { onTap() }

        @objc func doubleTapped(_ gesture: UITapGestureRecognizer) {
            guard let scroll = gesture.view as? ZoomScrollView else { return }
            if scroll.zoomScale > scroll.minimumZoomScale * 1.01 {
                scroll.setZoomScale(scroll.minimumZoomScale, animated: true)
                return
            }
            let target = min(scroll.minimumZoomScale * 3, scroll.maximumZoomScale)
            let point = gesture.location(in: scroll.imageView)
            let size = CGSize(width: scroll.bounds.width / target, height: scroll.bounds.height / target)
            scroll.zoom(to: CGRect(x: point.x - size.width / 2, y: point.y - size.height / 2, width: size.width, height: size.height), animated: true)
        }
    }
}

struct FilePDFPage: View {
    let url: URL
    let id: String
    let find: FileFindHandle
    let toggleChrome: () -> Void

    @State private var document: PDFDocument?
    @State private var checked = false
    @State private var page = 1

    var body: some View {
        ZStack(alignment: .bottom) {
            if let document {
                PDFKitView(document: document, id: id, find: find, onTap: toggleChrome) { page = $0 }
                    .ignoresSafeArea(edges: .bottom)
                if document.pageCount > 1 {
                    Text(FileViewerText.format("position", page, document.pageCount))
                        .font(.caption.monospacedDigit())
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .background(.regularMaterial, in: Capsule())
                        .padding(.bottom, 12)
                        .allowsHitTesting(false)
                }
            } else if checked {
                ContentUnavailableView(FileViewerText.text("failed"), systemImage: "doc.questionmark")
            } else {
                ProgressView().controlSize(.large)
            }
        }
        .task(id: url) {
            document = PDFDocument(url: url)
            checked = true
        }
    }
}

struct PDFKitView: UIViewRepresentable {
    let document: PDFDocument
    let id: String
    let find: FileFindHandle
    let onTap: () -> Void
    let pageChanged: (Int) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onTap: onTap, report: pageChanged) }

    func makeUIView(context: Context) -> PDFView {
        let view = PDFView()
        view.document = document
        view.autoScales = true
        view.displayMode = .singlePageContinuous
        view.displayDirection = .vertical
        view.isFindInteractionEnabled = true
        let tap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.tapped))
        tap.delegate = context.coordinator
        view.addGestureRecognizer(tap)
        NotificationCenter.default.addObserver(
            context.coordinator,
            selector: #selector(Coordinator.pageChanged(_:)),
            name: .PDFViewPageChanged,
            object: view
        )
        find.register(id) { [weak view] in presentFind(view?.findInteraction) }
        return view
    }

    func updateUIView(_ view: PDFView, context: Context) {
        context.coordinator.onTap = onTap
        context.coordinator.report = pageChanged
        find.register(id) { [weak view] in presentFind(view?.findInteraction) }
    }

    static func dismantleUIView(_ view: PDFView, coordinator: Coordinator) {
        NotificationCenter.default.removeObserver(coordinator)
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var onTap: () -> Void
        var report: (Int) -> Void

        init(onTap: @escaping () -> Void, report: @escaping (Int) -> Void) {
            self.onTap = onTap
            self.report = report
        }

        @objc func tapped() { onTap() }

        @objc func pageChanged(_ notification: Notification) {
            guard let view = notification.object as? PDFView,
                  let page = view.currentPage,
                  let index = view.document?.index(for: page)
            else { return }
            report(index + 1)
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
            true
        }
    }
}

struct FileMediaPage: View {
    let url: URL
    let isCurrent: Bool
    let isVideo: Bool

    @State private var player: AVPlayer?

    var body: some View {
        ZStack {
            if !isVideo {
                Label(FileViewerText.text("audio"), systemImage: "waveform")
                    .labelStyle(.iconOnly)
                    .font(.largeTitle)
                    .foregroundStyle(.secondary)
            }
            if let player {
                VideoPlayer(player: player)
            }
        }
        .onAppear {
            if player == nil { player = AVPlayer(url: url) }
        }
        .onChange(of: isCurrent) { _, current in
            if !current { player?.pause() }
        }
        .onDisappear { player?.pause() }
    }
}

struct FileSystemPage: View {
    let item: FileViewerItem
    let url: URL
    let opensOnAppear: Bool

    @State private var previewing: URL?

    var body: some View {
        ContentUnavailableView {
            Label(item.name, systemImage: "doc")
        } description: {
            Text(FileViewerText.text("systemTitle"))
                .foregroundStyle(Color.hmMuted)
        } actions: {
            Button(FileViewerText.text("systemOpen")) { previewing = url }
                .prominentButton(.bordered)
        }
        .quickLookPreview($previewing)
        .task {
            if opensOnAppear { previewing = url }
        }
    }
}
#endif
