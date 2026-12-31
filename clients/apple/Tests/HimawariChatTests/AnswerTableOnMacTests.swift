#if os(macOS)
import AppKit
import HimawariDesign
import SwiftUI
import Testing
@testable import HimawariChat

@MainActor
@Suite struct AnswerTableOnMacTests {
    @MainActor
    private final class Measured {
        var height: CGFloat = 0
    }

    private func height(of meaning: String, width: CGFloat) async throws -> CGFloat {
        _ = NSApplication.shared
        let measured = Measured()
        let table = AnswerTable(header: ["部分", "意思"], rows: [["**ぶっちゃけ**", meaning]])
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { measured.height = $0 }
            .frame(width: width)
        let host = NSHostingView(rootView: table)
        host.frame = NSRect(x: 0, y: 0, width: width, height: 600)
        let window = NSWindow(contentRect: host.frame, styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        window.contentView = host
        window.orderFrontRegardless()
        var steady = 0
        var last: CGFloat = 0
        for _ in 0..<100 where steady < 5 {
            host.layoutSubtreeIfNeeded()
            try await Task.sleep(for: .milliseconds(20))
            steady = measured.height > 0 && measured.height == last ? steady + 1 : 0
            last = measured.height
        }
        try #require(steady >= 5, "the table never settled")
        return last
    }

    @Test func aCellStaysOnOneLineWhenTheWindowHasRoomForIt() async throws {
        let meaning = "口语，等于“坦白说”“说真的”。"
        let short = try await height(of: "口语。", width: 692)
        #expect(abs(try await height(of: meaning, width: 692) - short) < 1)
        #expect(try await height(of: meaning, width: 220) > short + 10)
    }

    @Test func aTableLaidOutInAWideWindowLetsTheWindowBecomeNarrow() async throws {
        _ = NSApplication.shared
        let wide: CGFloat = 692
        let narrow: CGFloat = 300
        let measured = Measured()
        let table = AnswerTable(header: ["领域", "内容", "时间"], rows: [["自贸协定", "中国与欧洲国家签的第一个 FTA", "2013 年签署，2014 年 7 月生效"]])
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { measured.height = $0 }
        let controller = NSHostingController(rootView: table)
        controller.sizingOptions = []
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: wide, height: 600), styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        window.contentView = controller.view
        window.orderFrontRegardless()
        for _ in 0..<100 where measured.height < DesignTokens.Chat.tableRowPadding * 4 {
            controller.view.layoutSubtreeIfNeeded()
            try await Task.sleep(for: .milliseconds(20))
        }
        try #require(measured.height >= DesignTokens.Chat.tableRowPadding * 4, "the table never showed its rows")
        let needed = controller.sizeThatFits(in: NSSize(width: narrow, height: 600)).width
        #expect(needed <= narrow + 1, "the table keeps the window \(needed) points wide")
    }
}
#endif
