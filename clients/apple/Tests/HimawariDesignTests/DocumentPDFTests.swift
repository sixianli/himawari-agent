import Foundation
import HimawariCore
import PDFKit
import Testing
import WebKit
#if canImport(AppKit)
import AppKit
#endif

@testable import HimawariDesign

@MainActor
@Suite struct DocumentPDFTests {
    @Test func aMarkdownFileBecomesAPdfWhoseTextCanBeRead() async throws {
        #if canImport(AppKit)
        _ = NSApplication.shared
        #endif
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let source = folder.appendingPathComponent("北海骑行攻略.md")
        try Data("# 北海两日骑行\n\n第一天沿银滩往东，约 **28 公里**。\n\n- 出发 8:00\n".utf8).write(to: source)

        let pdf = try await DocumentPDF.shareable(source, name: "北海骑行攻略.md", kind: .markdown, as: .pdf)

        #expect(pdf.lastPathComponent == "北海骑行攻略.pdf")
        let document = try #require(PDFDocument(url: pdf))
        #expect(document.pageCount >= 1)
        let text = (document.string ?? "").precomposedStringWithCompatibilityMapping.replacingOccurrences(of: "\\s", with: "", options: .regularExpression)
        #expect(text.contains("第一天沿银滩往东"))
    }

    @Test func choosingTheOriginalOrSharingAnotherKindKeepsTheFile() async throws {
        let source = URL(fileURLWithPath: "/tmp/封面.png")
        #expect(try await DocumentPDF.shareable(source, name: "封面.png", kind: .image, as: .pdf) == source)
        let markdown = URL(fileURLWithPath: "/tmp/a.md")
        #expect(try await DocumentPDF.shareable(markdown, name: "a.md", kind: .markdown, as: .original) == markdown)
    }

    @Test func markdownTurnsIntoTheSameBlocksTheAppShows() {
        let html = MarkdownHTML.document("## 标题\n\n**粗** 和 `code` <b>\n\n| a | b |\n| --- | --- |\n| 1 | 2 |", title: "x")
        #expect(html.contains("<h2>标题</h2>"))
        #expect(html.contains("<strong>粗</strong>"))
        #expect(html.contains("<code>code</code>"))
        #expect(html.contains("&lt;b&gt;"))
        #expect(html.contains("<td>1</td>"))
    }

    @Test func aListInsideAListStaysInsideItInThePdf() {
        let html = MarkdownHTML.document("3. 一\n   - 里\n   - 面\n4. 二", title: "x")
        #expect(html.contains("<ol start=\"3\"><li>一<ul><li>里</li><li>面</li></ul></li><li>二</li></ol>"))
    }

    @Test func thePdfKeepsTheFileNameWithAPdfExtension() {
        #expect(DocumentPDF.fileName(for: "报告.final.html") == "报告.final.pdf")
        #expect(DocumentPDF.fileName(for: "notes") == "notes.pdf")
    }

    @Test func webKitAsksBeforeALocalPageLeavesForTheInternet() {
        let asked = NSSelectorFromString("webView:decidePolicyForNavigationAction:decisionHandler:")
        #expect(LocalPageNavigation().responds(to: asked))
        #expect(PageLoader().responds(to: asked))
        #expect(LocalPageNavigation.policy(for: URL(fileURLWithPath: "/tmp/a.html")) == .allow)
        #expect(LocalPageNavigation.policy(for: URL(string: "https://example.com/")) == .cancel)
    }
}
