import HimawariCore
import SwiftUI

public struct LookMark: View {
    public static let pixels = 132

    private let look: ShownLook?
    private let motion: SunflowerMark.Motion
    private let pixels: Int
    @Environment(\.looks) private var looks

    public init(_ look: ShownLook? = nil, motion: SunflowerMark.Motion = .still, pixels: Int = LookMark.pixels) {
        self.look = look
        self.motion = motion
        self.pixels = pixels
    }

    public var body: some View {
        if let file = (look ?? looks?.shown ?? Looks.worn).file(.idle), let image = LookImages.read(file, side: pixels) {
            Image(decorative: image, scale: 1)
                .resizable()
                .scaledToFit()
                .clipShape(Circle())
        } else {
            SunflowerMark(motion: motion)
        }
    }
}

extension EnvironmentValues {
    @Entry public var looks: Looks? = nil
}
