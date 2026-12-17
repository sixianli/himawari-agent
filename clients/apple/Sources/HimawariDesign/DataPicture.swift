import SwiftUI
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

public struct DataPicture: View {
    private let image: Image?

    public init(data: Data) {
        #if os(iOS)
        image = UIImage(data: data).map { Image(uiImage: $0) }
        #elseif os(macOS)
        image = NSImage(data: data).map { Image(nsImage: $0) }
        #endif
    }

    public var isReadable: Bool { image != nil }

    public var body: some View {
        if let image {
            image
                .resizable()
                .scaledToFit()
        }
    }
}
