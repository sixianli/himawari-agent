import SwiftUI

public struct FoldedText: View {
    private let text: String
    private let lines: Int
    @State private var open = false
    @State private var shownHeight: CGFloat = 0
    @State private var fullHeight: CGFloat = 0

    public init(_ text: String, lines: Int) {
        self.text = text
        self.lines = lines
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Chat.answerBlockGap / 2) {
            Text(text)
                .hmType(DesignTokens.TypeScale.secondary)
                .foregroundStyle(Color.hmText)
                .textSelection(.enabled)
                .lineLimit(open ? nil : lines)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { shownHeight = $0 }
                .background(alignment: .topLeading) {
                    Text(text)
                        .hmType(DesignTokens.TypeScale.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .hidden()
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { fullHeight = $0 }
                }
            if open || fullHeight > shownHeight + 1 {
                Button(ContentText.text(open ? "less" : "more")) {
                    open.toggle()
                }
            }
        }
    }
}

enum ContentText {
    static func text(_ key: String) -> String {
        Bundle.module.localizedString(forKey: "content.\(key)", value: nil, table: nil)
    }

    static func format(_ key: String, _ arguments: CVarArg...) -> String {
        String(format: text(key), locale: Locale.current, arguments: arguments)
    }
}
