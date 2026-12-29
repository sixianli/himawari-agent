import SwiftUI

public struct WholeTitle: View {
    private let words: String

    init(_ words: String) {
        self.words = words
    }

    public var body: some View {
        Text(words)
            .lineLimit(nil)
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
    }
}

public struct UnavailableState: View {
    private let title: String
    private let systemImage: String
    private let detail: String?

    public init(_ title: String, systemImage: String, detail: String? = nil) {
        self.title = title
        self.systemImage = systemImage
        self.detail = detail
    }

    public var body: some View {
        ContentUnavailableView {
            Label(wholeTitle: title, systemImage: systemImage)
        } description: {
            if let detail {
                Text(detail).foregroundStyle(Color.hmMuted)
            }
        }
    }
}
