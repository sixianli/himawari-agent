import SwiftUI

extension EnvironmentValues {
    @Entry public var underMessage: (@MainActor (_ messageId: String) -> AnyView)? = nil
}
