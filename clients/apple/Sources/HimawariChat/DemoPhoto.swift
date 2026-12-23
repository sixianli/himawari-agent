#if DEBUG
import HimawariDesign
import SwiftUI

@MainActor
enum DemoPhoto {
    static let width: CGFloat = 640
    static let height: CGFloat = 480

    static func data(_ icon: IconName) -> Data? {
        let picture = Icon(icon, size: height / 2)
            .foregroundStyle(Color.hmText)
            .frame(width: width, height: height)
            .background(Color.hmFillStrong)
            .background(Color.hmBackground)
        let renderer = ImageRenderer(content: picture)
        #if canImport(UIKit)
        return renderer.uiImage?.jpegData(compressionQuality: 0.8)
        #elseif canImport(AppKit)
        return renderer.nsImage?.tiffRepresentation
        #else
        return nil
        #endif
    }
}
#endif
