#if os(iOS)
import HimawariCore
import UIKit

@MainActor
final class OwnWindow: HimawariWindow {
    private var cover: UIWindow?
    private var touched: [ScreenSpot] = []

    var place: HimawariWindowPlace {
        switch UIApplication.shared.applicationState {
        case .active: .inFront
        case .inactive: .covered
        default: .away
        }
    }

    func startFeeling() {
        touched = []
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        guard let scene = scenes.first(where: { $0.activationState == .foregroundActive }) ?? scenes.first else { return }
        let cover = UIWindow(windowScene: scene)
        let page = UIViewController()
        page.view = TouchCatcher { [weak self] in self?.touched.append($0) }
        cover.rootViewController = page
        cover.windowLevel = .alert + 1
        cover.isHidden = false
        self.cover = cover
    }

    func felt() -> [ScreenSpot] { touched }

    func stopFeeling() {
        cover?.isHidden = true
        cover = nil
    }
}

private final class TouchCatcher: UIView {
    private let tell: @MainActor (ScreenSpot) -> Void

    init(tell: @escaping @MainActor (ScreenSpot) -> Void) {
        self.tell = tell
        super.init(frame: .zero)
        backgroundColor = .clear
        accessibilityElementsHidden = true
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let screen = window?.bounds, screen.width > 0, screen.height > 0 else { return }
        for touch in touches {
            let place = touch.location(in: nil)
            tell(ScreenSpot(x: place.x / screen.width, y: place.y / screen.height))
        }
    }
}
#endif
