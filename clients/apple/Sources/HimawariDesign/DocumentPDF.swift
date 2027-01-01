import Foundation
import HimawariCore
import WebKit
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

public enum DocumentShareFormat: Sendable {
    case pdf
    case original
}

public enum DocumentPDFError: Error {
    case unreadable
    case notRendered
}

public enum DocumentPDF {
    static let paper = CGSize(width: 595.2, height: 841.8)
    static let margin: CGFloat = 48

    public static func fileName(for name: String) -> String {
        let base = ((name as NSString).lastPathComponent as NSString).deletingPathExtension
        return (base.isEmpty ? "document" : base) + ".pdf"
    }

    @MainActor
    public static func shareable(_ url: URL, name: String, kind: FileViewKind, as format: DocumentShareFormat) async throws -> URL {
        guard format == .pdf, kind.sharesAsPDF else { return url }
        return try await make(from: url, name: name, kind: kind)
    }

    @MainActor
    public static func make(from source: URL, name: String, kind: FileViewKind) async throws -> URL {
        let shelf = FileManager.default.temporaryDirectory.appendingPathComponent("share-pdf", isDirectory: true)
        try? FileManager.default.removeItem(at: shelf)
        let folder = shelf.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let page: URL
        let readable: URL
        switch kind {
        case .markdown:
            page = folder.appendingPathComponent("page.html")
            let title = ((name as NSString).lastPathComponent as NSString).deletingPathExtension
            try await writeHTML(from: source, title: title, to: page)
            readable = folder
        case .html:
            page = source
            readable = source.deletingLastPathComponent()
        default:
            throw DocumentPDFError.unreadable
        }
        let output = folder.appendingPathComponent(fileName(for: name))
        let loader = PageLoader()
        let view = try await loader.load(page, readAccess: readable)
        try await PagePrinter.print(view, to: output)
        guard FileManager.default.fileExists(atPath: output.path) else { throw DocumentPDFError.notRendered }
        return output
    }

    @concurrent
    private static func writeHTML(from source: URL, title: String, to page: URL) async throws {
        guard let data = try? Data(contentsOf: source), let text = String(data: data, encoding: .utf8) else {
            throw DocumentPDFError.unreadable
        }
        try Data(MarkdownHTML.document(text, title: title).utf8).write(to: page)
    }
}

@MainActor
final class PageLoader: NSObject, WKNavigationDelegate {
    private var continuation: CheckedContinuation<Void, Error>?
    private var view: WKWebView?

    func load(_ url: URL, readAccess: URL) async throws -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = true
        let page = WKWebView(frame: CGRect(origin: .zero, size: DocumentPDF.paper), configuration: configuration)
        page.navigationDelegate = self
        view = page
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            self.continuation = continuation
            page.loadFileURL(url, allowingReadAccessTo: readAccess)
        }
        _ = try? await page.callAsyncJavaScript("await document.fonts.ready; return true;", contentWorld: .page)
        page.navigationDelegate = nil
        view = nil
        return page
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
    ) {
        decisionHandler(LocalPageNavigation.policy(for: navigationAction.request.url))
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        finish(nil)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
        finish(error)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
        finish(error)
    }

    private func finish(_ error: (any Error)?) {
        guard let continuation else { return }
        self.continuation = nil
        if let error { continuation.resume(throwing: error) } else { continuation.resume() }
    }
}

#if os(iOS)
@MainActor
private enum PagePrinter {
    static func print(_ view: WKWebView, to output: URL) async throws {
        let paper = CGRect(origin: .zero, size: DocumentPDF.paper)
        let renderer = PaperRenderer(paper: paper, printable: paper.insetBy(dx: DocumentPDF.margin, dy: DocumentPDF.margin))
        renderer.addPrintFormatter(view.viewPrintFormatter(), startingAtPageAt: 0)
        let pages = renderer.numberOfPages
        guard pages > 0 else { throw DocumentPDFError.notRendered }
        let data = UIGraphicsPDFRenderer(bounds: paper).pdfData { context in
            renderer.prepare(forDrawingPages: NSRange(location: 0, length: pages))
            for page in 0..<pages {
                context.beginPage()
                renderer.drawPage(at: page, in: context.pdfContextBounds)
            }
        }
        try data.write(to: output)
    }
}

private final class PaperRenderer: UIPrintPageRenderer {
    private let paper: CGRect
    private let printable: CGRect

    init(paper: CGRect, printable: CGRect) {
        self.paper = paper
        self.printable = printable
        super.init()
    }

    override var paperRect: CGRect { paper }
    override var printableRect: CGRect { printable }
}
#elseif os(macOS)
@MainActor
private enum PagePrinter {
    static func print(_ view: WKWebView, to output: URL) async throws {
        let info = NSPrintInfo()
        info.paperSize = DocumentPDF.paper
        info.topMargin = DocumentPDF.margin
        info.bottomMargin = DocumentPDF.margin
        info.leftMargin = DocumentPDF.margin
        info.rightMargin = DocumentPDF.margin
        info.horizontalPagination = .fit
        info.verticalPagination = .automatic
        info.isHorizontallyCentered = false
        info.isVerticallyCentered = false
        info.jobDisposition = .save
        info.dictionary().setObject(output, forKey: NSPrintInfo.AttributeKey.jobSavingURL.rawValue as NSString)
        let window = NSWindow(
            contentRect: NSRect(origin: CGPoint(x: -20_000, y: -20_000), size: DocumentPDF.paper),
            styleMask: .borderless,
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = view
        defer { window.close() }
        let operation = view.printOperation(with: info)
        operation.showsPrintPanel = false
        operation.showsProgressPanel = false
        operation.view?.frame = NSRect(origin: .zero, size: DocumentPDF.paper)
        let done = PrintDone()
        let succeeded = await withCheckedContinuation { (continuation: CheckedContinuation<Bool, Never>) in
            done.continuation = continuation
            operation.runModal(for: window, delegate: done, didRun: #selector(PrintDone.printOperationDidRun(_:success:contextInfo:)), contextInfo: nil)
        }
        guard succeeded else { throw DocumentPDFError.notRendered }
    }
}

private final class PrintDone: NSObject {
    var continuation: CheckedContinuation<Bool, Never>?

    @objc func printOperationDidRun(_ operation: NSPrintOperation, success: Bool, contextInfo: UnsafeMutableRawPointer?) {
        continuation?.resume(returning: success)
        continuation = nil
    }
}
#endif

public enum MarkdownHTML {
    public static func document(_ source: String, title: String) -> String {
        let body = AnswerMarkdown.blocks(source).map(block).joined(separator: "\n")
        return """
        <!DOCTYPE html>
        <html>
        <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <title>\(escape(title))</title>
        <style>\(style)</style>
        </head>
        <body>
        \(body)
        </body>
        </html>
        """
    }

    static let style = """
    :root { color-scheme: light; }
    body { margin: 0; color: #1c1c1e; font: 12pt/1.45 ui-serif, "Songti SC", serif; -webkit-text-size-adjust: none; }
    p, ul, ol, blockquote, pre, table, h1, h2, h3, h4, h5, h6 { margin: 0 0 0.75em; }
    h1, h2, h3, h4, h5, h6 { font-size: 1em; font-weight: 600; break-after: avoid; }
    ul, ol { padding-left: 1.4em; }
    blockquote { border-left: 3px solid #d1d1d6; padding-left: 10px; color: #6b6b70; }
    code { font: 0.9em ui-monospace, Menlo, monospace; background: #f2f2f7; border-radius: 4px; padding: 0 3px; }
    pre { background: #f2f2f7; border-radius: 10px; padding: 10px 12px; white-space: pre-wrap; overflow-wrap: anywhere; }
    pre code { background: none; padding: 0; }
    table { border-collapse: collapse; width: 100%; font-size: 0.85em; }
    th, td { border: 1px solid #d1d1d6; padding: 6px 8px; text-align: left; vertical-align: top; }
    th { background: #f2f2f7; font-weight: 600; }
    tr { break-inside: avoid; }
    hr { border: 0; border-top: 1px solid #d1d1d6; margin: 1em 0; }
    a { color: #0a63c9; }
    """

    static func block(_ block: AnswerBlock) -> String {
        switch block {
        case let .paragraph(text):
            "<p>\(inline(text))</p>"
        case let .heading(level, text):
            "<h\(min(max(level, 1), 6))>\(inline(text))</h\(min(max(level, 1), 6))>"
        case let .list(items):
            list(items[...])
        case let .quote(text):
            "<blockquote>\(inline(text))</blockquote>"
        case let .code(_, text):
            "<pre><code>\(escape(text))</code></pre>"
        case let .table(header, rows):
            "<table><thead><tr>" + header.map { "<th>\(inline($0))</th>" }.joined() + "</tr></thead><tbody>"
                + rows.map { "<tr>" + $0.map { "<td>\(inline($0))</td>" }.joined() + "</tr>" }.joined()
                + "</tbody></table>"
        case let .drawing(drawing):
            drawing.caption.isEmpty ? "" : "<p>\(inline(drawing.caption))</p>"
        case .rule:
            "<hr>"
        }
    }

    private static func list(_ items: ArraySlice<AnswerListItem>) -> String {
        guard let first = items.first else { return "" }
        var html = ""
        var rest = items
        while let item = rest.popFirst() {
            let under = rest.prefix { $0.depth > item.depth }
            rest = rest.dropFirst(under.count)
            html += "<li>\(inline(item.text))\(list(under))</li>"
        }
        if case let .number(start) = first.marker { return "<ol start=\"\(start)\">\(html)</ol>" }
        return "<ul>\(html)</ul>"
    }

    static func inline(_ source: String) -> String {
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace, failurePolicy: .returnPartiallyParsedIfPossible)
        let parsed = (try? AttributedString(markdown: source, options: options)) ?? AttributedString(source)
        var html = ""
        for run in parsed.runs {
            var piece = escape(String(parsed[run.range].characters)).replacingOccurrences(of: "\n", with: "<br>")
            let intent = run.inlinePresentationIntent ?? []
            if intent.contains(.code) { piece = "<code>\(piece)</code>" }
            if intent.contains(.strikethrough) { piece = "<del>\(piece)</del>" }
            if intent.contains(.emphasized) { piece = "<em>\(piece)</em>" }
            if intent.contains(.stronglyEmphasized) { piece = "<strong>\(piece)</strong>" }
            if let link = run.link { piece = "<a href=\"\(escape(link.absoluteString))\">\(piece)</a>" }
            html += piece
        }
        return html
    }

    static func escape(_ text: String) -> String {
        text
            .replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
            .replacingOccurrences(of: "\"", with: "&quot;")
    }
}
