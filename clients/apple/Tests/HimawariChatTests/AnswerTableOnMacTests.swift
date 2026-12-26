#if os(macOS)
import AppKit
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
}
#endif
