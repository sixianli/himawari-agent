#if DEBUG && os(macOS)
import SwiftUI

@MainActor
enum TranscriptProbe {
    enum Part: CaseIterable {
        case lazyStack
        case follow
        case sizeAnchor
        case legacyScroller
        case edgeEffect
    }

    static var without: Set<Part> = []
    private(set) static var readings: [String] = []
    private static let kept = 60

    static func start(without parts: Set<Part>) {
        without = parts
        readings = []
    }

    static func read(_ geometry: ScrollGeometry, _ state: String) {
        readings = Array((readings + ["content=\(geometry.contentSize) container=\(geometry.containerSize) offset=\(geometry.contentOffset) insets=\(geometry.contentInsets) visible=\(geometry.visibleRect) \(state)"]).suffix(kept))
    }
}
#endif
