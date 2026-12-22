import SwiftUI

public struct AppLogo: View {
    private let light: Data?
    private let dark: Data?
    private let fallback: IconName
    @Environment(\.colorScheme) private var colorScheme
    @ScaledMetric(relativeTo: .body) private var unit: CGFloat = 1

    public init(light: Data?, dark: Data?, fallback: IconName) {
        self.light = light
        self.dark = dark
        self.fallback = fallback
    }

    public var body: some View {
        if let data = colorScheme == .dark ? dark ?? light : light {
            let picture = DataPicture(data: data)
            if picture.isReadable {
                picture
                    .frame(width: RowIcon.size * unit, height: RowIcon.size * unit)
                    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                    .accessibilityHidden(true)
            } else {
                RowIcon(fallback)
            }
        } else {
            RowIcon(fallback)
        }
    }
}
