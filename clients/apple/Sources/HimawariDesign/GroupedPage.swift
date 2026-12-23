import SwiftUI

public struct GroupedPage<Content: View>: View {
    private let title: String?
    private let closeSections: Bool
    private let content: Content

    public init(_ title: String? = nil, closeSections: Bool = false, @ViewBuilder content: () -> Content) {
        self.title = title
        self.closeSections = closeSections
        self.content = content()
    }

    public var body: some View {
        #if os(iOS)
        List { content }
            .listStyle(.insetGrouped)
            .listSectionSpacing(closeSections ? .compact : .default)
            .contentMargins(.top, PageLayout.firstGroupTop, for: .scrollContent)
            .pageBackground()
            .modifier(PageTitle(title: title))
        #else
        Form { content }
            .formStyle(.grouped)
            .scrollContentBackground(.hidden)
            .pageBackground()
            .modifier(PageTitle(title: title))
        #endif
    }
}

public struct ReadingPage<Content: View>: View {
    private let content: Content

    public init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    public var body: some View {
        ScrollView { content }
            .background(Color.hmPageCard.ignoresSafeArea())
    }
}

private struct PageTitle: ViewModifier {
    let title: String?

    func body(content: Content) -> some View {
        #if os(iOS)
        if let title {
            content
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
        } else {
            content
        }
        #else
        content.pageHeader(title)
        #endif
    }
}

extension View {
    public func pageBackground() -> some View {
        background(Color.hmPage.ignoresSafeArea())
    }
}

extension Color {
    public static var hmPage: Color {
        #if os(iOS)
        Color(uiColor: .systemGroupedBackground)
        #else
        hmBackground
        #endif
    }

    public static var hmPageCard: Color {
        #if os(iOS)
        Color(uiColor: .secondarySystemGroupedBackground)
        #else
        hmSurface
        #endif
    }
}
