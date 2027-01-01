import CoreGraphics
import Foundation
import HimawariCore
import ImageIO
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

public struct LookFigure: View {
    private let look: ShownLook

    public init(_ look: ShownLook) {
        self.look = look
    }

    public var body: some View {
        if let file = look.file(.idle), let image = LookImages.read(file, side: LookLayout.figurePixels) {
            Image(decorative: image, scale: 1)
                .resizable()
                .scaledToFit()
        }
    }
}

public struct LookPixels: View {
    private let data: Data
    private let fills: Bool
    @State private var picture: CGImage?

    public init(_ data: Data, fills: Bool = false) {
        self.data = data
        self.fills = fills
    }

    public var body: some View {
        ZStack {
            if let picture {
                Image(decorative: picture, scale: 1)
                    .resizable()
                    .aspectRatio(contentMode: fills ? .fill : .fit)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task(id: data) { picture = await Self.read(data) }
    }

    @concurrent
    private static func read(_ data: Data) async -> CGImage? {
        let options = [kCGImageSourceShouldCacheImmediately: true] as CFDictionary
        return CGImageSourceCreateWithData(data as CFData, nil).flatMap { CGImageSourceCreateImageAtIndex($0, 0, options) }
    }
}

extension EnvironmentValues {
    @Entry public var looks: Looks? = nil
}
