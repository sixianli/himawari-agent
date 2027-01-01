import HimawariCore
import SwiftUI

public struct AppLogo: View {
    private let light: String?
    private let dark: String?
    private let fallback: IconName?
    private let size: CGFloat
    @Environment(\.colorScheme) private var colorScheme
    @ScaledMetric(relativeTo: .body) private var unit: CGFloat = 1
    @State private var drawn: Drawn?

    private struct Drawn {
        let from: String
        let picture: DataPicture?
    }

    public init(light: String?, dark: String?, fallback: IconName?, size: CGFloat = RowIcon.size) {
        self.light = light
        self.dark = dark
        self.fallback = fallback
        self.size = size
    }

    private var wanted: String? { colorScheme == .dark ? dark ?? light : light }

    private var showsFallback: Bool {
        guard let wanted else { return true }
        return drawn?.from == wanted && drawn?.picture == nil
    }

    public var body: some View {
        ZStack {
            if let picture = drawn?.picture, wanted != nil {
                picture
            } else if showsFallback, let fallback {
                Image(fallback.rawValue, bundle: .module)
                    .renderingMode(.template)
                    .resizable()
                    .foregroundStyle(DesignTokens.Colors.rowIcon.color)
            }
        }
        .frame(width: size * unit, height: size * unit)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .accessibilityHidden(true)
        .task(id: wanted) {
            guard let wanted else {
                drawn = nil
                return
            }
            let picture = await Data.decodedImage(from: wanted).map(DataPicture.init(data:))
            drawn = Drawn(from: wanted, picture: picture?.isReadable == true ? picture : nil)
        }
    }
}
