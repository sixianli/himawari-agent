import HimawariCore
import SwiftUI

extension EnvironmentValues {
    @Entry public var openBrowserLive: (@MainActor (BrowserLiveOpening) -> Void)? = nil
}
