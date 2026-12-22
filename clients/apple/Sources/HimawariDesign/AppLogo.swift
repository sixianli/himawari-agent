import HimawariCore
import SwiftUI

public struct AppLogo: View {
    private let light: String?
    private let dark: String?
    private let fallback: IconName
    @Environment(\.colorScheme) private var colorScheme
    @ScaledMetric(relativeTo: .body) private var unit: CGFloat = 1
    @State private var picture: DataPicture?

    public init(light: String?, dark: String?, fallback: IconName) {
        self.light = light
        self.dark = dark
        self.fallback = fallback
    }

    private var wanted: String? { colorScheme == .dark ? dark ?? light : light }

    public var body: some View {
        Group {
            if let picture, picture.isReadable {
                picture
                    .frame(width: RowIcon.size * unit, height: RowIcon.size * unit)
                    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                    .accessibilityHidden(true)
            } else {
                RowIcon(fallback)
            }
        }
        .task(id: wanted) {
            guard let wanted else {
                picture = nil
                return
            }
            picture = await Data.decodedImage(from: wanted).map(DataPicture.init(data:))
        }
    }
}
