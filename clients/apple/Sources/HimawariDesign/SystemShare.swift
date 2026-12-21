#if os(iOS)
import UIKit

@MainActor
public enum SystemShare {
    public static func present(_ items: [Any], from source: UIView? = nil) {
        guard let presenter = topController() else { return }
        let controller = UIActivityViewController(activityItems: items, applicationActivities: nil)
        if let popover = controller.popoverPresentationController {
            let anchor = source ?? presenter.view
            popover.sourceView = anchor
            if let anchor { popover.sourceRect = CGRect(x: anchor.bounds.midX, y: anchor.bounds.midY, width: 1, height: 1) }
        }
        presenter.present(controller, animated: true)
    }

    static func topController() -> UIViewController? {
        let windows = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .filter { $0.activationState == .foregroundActive }
            .flatMap(\.windows)
        var top = (windows.first(where: \.isKeyWindow) ?? windows.first)?.rootViewController
        while let presented = top?.presentedViewController, !presented.isBeingDismissed { top = presented }
        return top
    }
}
#endif
#if os(macOS)
import AppKit

@MainActor
public enum SystemShare {
    public static func present(_ items: [Any]) {
        guard let view = NSApp.keyWindow?.contentView else { return }
        NSSharingServicePicker(items: items).show(relativeTo: NSRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1), of: view, preferredEdge: .minY)
    }
}
#endif
