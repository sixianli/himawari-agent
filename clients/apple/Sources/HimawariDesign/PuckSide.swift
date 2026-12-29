import SwiftUI

@propertyWrapper
public struct PuckSide: DynamicProperty {
    @ScaledMetric private var scaled: CGFloat
    private let largest: CGFloat

    public init(_ side: CGFloat = DesignTokens.Chat.puckSize, upTo largest: CGFloat = DesignTokens.Chat.puckLargestSize) {
        self.largest = largest
        _scaled = ScaledMetric(wrappedValue: side, relativeTo: .body)
    }

    public var wrappedValue: CGFloat {
        min(scaled, largest)
    }
}
