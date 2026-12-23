#if os(macOS)
import ApplicationServices
import CoreGraphics
import Foundation

enum MacControlGrant {
    static let targetKeySymbol = "kAXTrustedCheckOptionTargetBundleIdentifier"

    static var givesOneAppAtATime: Bool { targetKey != nil }

    static func allows(_ bundleId: String, asking: Bool = false) -> Bool {
        var options: [String: Any] = ["AXTrustedCheckOptionPrompt": asking]
        if let targetKey { options[targetKey] = bundleId }
        return AXIsProcessTrustedWithOptions(options as CFDictionary)
    }

    static var allowsKeyEvents: Bool { CGPreflightPostEventAccess() }
    static var allowsPictures: Bool { CGPreflightScreenCaptureAccess() }

    private static let targetKey: String? = {
        guard let everything = UnsafeMutableRawPointer(bitPattern: -2), let symbol = dlsym(everything, targetKeySymbol) else { return nil }
        return symbol.assumingMemoryBound(to: Unmanaged<CFString>.self).pointee.takeUnretainedValue() as String
    }()
}
#endif
