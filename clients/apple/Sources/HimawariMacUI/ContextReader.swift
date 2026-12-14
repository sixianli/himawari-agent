#if os(macOS)
import AppKit
import ApplicationServices
import Foundation
import HimawariCore

enum ContextReader {
    @MainActor
    static func snapshot(seesFrontmost: Bool, excluding ownBundleId: String?) -> ContextSnapshot {
        guard let app = NSWorkspace.shared.frontmostApplication, app.bundleIdentifier != ownBundleId else {
            return ContextSnapshot()
        }
        let front = FrontApp(name: app.localizedName ?? app.bundleIdentifier ?? "", bundleId: app.bundleIdentifier)
        guard AXIsProcessTrusted() else { return ContextSnapshot(frontApp: seesFrontmost ? front : nil) }
        let element = AXUIElementCreateApplication(app.processIdentifier)
        let window = child(element, kAXFocusedWindowAttribute)
        let documentText = window.flatMap { text($0, kAXDocumentAttribute) }
        let document = documentText.flatMap(URL.init(string:)).flatMap { $0.isFileURL ? $0 : nil }
        let focused = child(element, kAXFocusedUIElementAttribute)
        let selection = focused.flatMap { text($0, kAXSelectedTextAttribute) }
        return ContextSnapshot(
            frontApp: seesFrontmost ? front : nil,
            document: seesFrontmost ? document : nil,
            selection: selection
        )
    }

    private static func value(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
        return value
    }

    private static func child(_ element: AXUIElement, _ name: String) -> AXUIElement? {
        guard let value = value(element, name), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
        return (value as! AXUIElement)
    }

    private static func text(_ element: AXUIElement, _ name: String) -> String? {
        value(element, name) as? String
    }
}
#endif
