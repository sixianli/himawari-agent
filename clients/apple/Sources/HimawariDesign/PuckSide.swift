import SwiftUI

@propertyWrapper
public struct PuckSide: DynamicProperty {
    @ScaledMetric private var scaled: CGFloat

    public init(_ side: CGFloat = DesignTokens.Chat.puckSize) {
        _scaled = ScaledMetric(wrappedValue: side, relativeTo: .body)
    }

    public var wrappedValue: CGFloat {
        min(scaled, DesignTokens.Chat.puckLargestSize)
    }
}
