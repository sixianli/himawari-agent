import Foundation
import HimawariCore

enum L {
    static func text(_ key: String) -> String {
        Bundle.module.localizedString(forKey: key, value: nil, table: nil)
    }

    static func format(_ key: String, _ arguments: CVarArg...) -> String {
        String(format: text(key), locale: Locale.current, arguments: arguments)
    }
}

enum DeviceActionsText {
    static var changed: String { L.text("actions.changed") }
    static var notSent: String { L.text("actions.notSent") }
    static var refused: String { L.text("actions.refused") }
    static var failed: String { L.text("actions.failed") }
    static var needsFace: String { L.text("actions.needsFace") }
    static var allowanceNotSaved: String { L.text("allowance.notSaved") }
    static var loginNotSaved: String { L.text("handOver.loginNotSaved") }
    static var filePasswordNotSaved: String { L.text("handOver.filePasswordNotSaved") }

    static func why(_ error: Error) -> String {
        switch error {
        case DeviceAPIError.server(let status, let code, _), ManageGatewayError.rejected(let status, let code, _):
            if status == 404 || status == 409 { return changed }
            return status == 403 && code?.hasSuffix("CONFIRM_REQUIRED") == true ? needsFace : refused
        default:
            break
        }
        switch OptionProblem(error) {
        case .turnedDown: return needsFace
        case .unreachable: return notSent
        case .outdated, .failed: return failed
        }
    }
}
