import HimawariCore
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
        let _ = MainWork.shared.note("page-view")
        #if DEBUG
        let _ = PageBuilds.add(title ?? "")
        #endif
        #if os(iOS)
        List { content }
            .listStyle(.insetGrouped)
            .listSectionSpacing(closeSections ? .custom(PageLayout.closeSectionGap) : .default)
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

#if DEBUG
@MainActor
public enum PageBuilds {
    public private(set) static var total = 0
    public private(set) static var byTitle: [String: Int] = [:]

    public static func add(_ title: String) {
        total += 1
        byTitle[title, default: 0] += 1
    }
}
#endif

public struct ReadingPage<Content: View>: View {
    private let color: Color
    private let content: Content

    public init(color: Color = .hmPageCard, @ViewBuilder content: () -> Content) {
        self.color = color
        self.content = content()
    }

    public var body: some View {
        scroll
            .background(color.ignoresSafeArea())
    }

    private var scroll: some View {
        #if os(macOS)
        SteadyScroll { content }
        #else
        ScrollView { content }
        #endif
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
    public func pageTitle(_ title: String) -> some View {
        modifier(PageTitle(title: title))
    }

    public func pageSearch(text: Binding<String>, prompt: String) -> some View {
        #if os(iOS)
        searchable(text: text, placement: .navigationBarDrawer(displayMode: .always), prompt: Text(prompt))
        #else
        searchable(text: text, prompt: Text(prompt))
        #endif
    }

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
