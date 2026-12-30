import HimawariCore
import SwiftUI

extension EnvironmentValues {
    @Entry public var openPhoneCall: (@MainActor (PhoneCallOpening) -> Void)? = nil
}
