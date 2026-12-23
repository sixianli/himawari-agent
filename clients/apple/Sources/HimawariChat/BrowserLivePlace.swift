import Foundation
import HimawariCore
import HimawariDesign
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

@MainActor
public enum BrowserLivePlace {
    static let storedName = "browser.live.place"

    public static var current: OwnerScreen? { place(in: .standard) ?? guess }

    static func place(in defaults: UserDefaults) -> OwnerScreen? {
        defaults.data(forKey: storedName).flatMap { try? JSONDecoder().decode(OwnerScreen.self, from: $0) }
    }

    static func remember(_ size: CGSize, scale: CGFloat, in defaults: UserDefaults = .standard) {
        let screen = OwnerScreen(width: size.width, height: size.height, scale: scale, mobile: mobile)
        guard let data = try? JSONEncoder().encode(screen) else { return }
        defaults.set(data, forKey: storedName)
    }

    #if os(iOS)
    static let mobile = true

    private static var guess: OwnerScreen? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        guard let window = (scenes.first { $0.activationState == .foregroundActive } ?? scenes.first)?.windows.first else { return nil }
        let bars = DesignTokens.Size.minTapTarget + DesignTokens.Size.composerHeight + DesignTokens.Size.composerBottom
        let height = window.bounds.height - window.safeAreaInsets.top - bars
        return OwnerScreen(width: window.bounds.width, height: height, scale: window.traitCollection.displayScale, mobile: mobile)
    }
    #else
    static let mobile = false

    private static var guess: OwnerScreen? {
        guard let window = NSApplication.shared.mainWindow ?? NSApplication.shared.windows.first, let content = window.contentView else { return nil }
        return OwnerScreen(width: content.bounds.width, height: content.bounds.height, scale: window.backingScaleFactor, mobile: mobile)
    }
    #endif
}
