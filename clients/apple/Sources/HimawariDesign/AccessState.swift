import HimawariCore
import SwiftUI

extension SenseState {
    public var label: String {
        let key = switch self {
        case .on: "on"
        case .off: "off"
        case .systemDenied: "systemDenied"
        case .serverPaused: "paused"
        case .serverUnsupported: "unsupported"
        }
        return Bundle.module.localizedString(forKey: "accessState.\(key)", value: nil, table: nil)
    }

    public var color: Color {
        switch self {
        case .on, .systemDenied: Color.hmSun
        case .off, .serverPaused, .serverUnsupported: Color.hmMuted
        }
    }
}
