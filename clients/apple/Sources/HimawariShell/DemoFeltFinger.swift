#if DEBUG && os(iOS)
import HimawariCore
import SwiftUI
import UIKit

struct DemoFeltFinger: View {
    @State private var window = OwnWindow()
    @State private var said = "waiting"
    @State private var left = false
    @State private var pressed = false

    var body: some View {
        Button { pressed = true } label: {
            Color.clear.contentShape(Rectangle())
        }
        .accessibilityIdentifier("finger.button")
        .overlay {
            VStack {
                Text(verbatim: said).accessibilityIdentifier("finger.felt")
                Text(verbatim: left ? "left" : "stayed").accessibilityIdentifier("finger.left")
                Text(verbatim: pressed ? "pressed" : "untouched").accessibilityIdentifier("finger.beneath")
            }
            .allowsHitTesting(false)
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didEnterBackgroundNotification)) { _ in left = window.place == .away }
        .task {
            window.startFeeling()
            while !Task.isCancelled, window.felt().isEmpty { try? await Task.sleep(for: .milliseconds(50)) }
            window.stopFeeling()
            guard let spot = window.felt().first else { return }
            said = "\(Int((spot.x * 1000).rounded())) \(Int((spot.y * 1000).rounded()))"
        }
    }
}
#endif
