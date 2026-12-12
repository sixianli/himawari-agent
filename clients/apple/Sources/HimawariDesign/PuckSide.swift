import SwiftUI

@propertyWrapper
public struct PuckSide: DynamicProperty {
    @ScaledMetric(relativeTo: .body) private var scaled = DesignTokens.Chat.puckSize

    public init() {}

    public var wrappedValue: CGFloat {
        min(scaled, DesignTokens.Chat.puckLargestSize)
    }
}
