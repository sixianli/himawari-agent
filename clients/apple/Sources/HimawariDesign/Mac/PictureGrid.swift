#if os(macOS)
import SwiftUI

public struct PictureGrid<Group: Identifiable, Cells: View, Footer: View>: View {
    private let groups: [Group]
    private let title: (Group) -> String
    private let cells: (Group) -> Cells
    private let footer: Footer

    public init(_ groups: [Group], title: @escaping (Group) -> String, @ViewBuilder cells: @escaping (Group) -> Cells, @ViewBuilder footer: () -> Footer) {
        self.groups = groups
        self.title = title
        self.cells = cells
        self.footer = footer()
    }

    public var body: some View {
        SteadyScroll {
            VStack(spacing: 0) {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: DesignTokens.Mac.photoSide), spacing: PageLayout.photoGap)], alignment: .leading, spacing: PageLayout.photoGap) {
                    ForEach(groups) { group in
                        Section {
                            cells(group)
                        } header: {
                            Text(title(group))
                                .hmType(DesignTokens.TypeScale.groupLabel)
                                .foregroundStyle(Color.hmMuted)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.top, DesignTokens.Size.pagePaddingX)
                                .padding(.bottom, DesignTokens.Mac.detailTitleGap)
                                .accessibilityAddTraits(.isHeader)
                        }
                    }
                }
                footer
            }
            .padding([.horizontal, .bottom], DesignTokens.Size.pagePaddingX)
        }
        .background(Color.hmBackground)
    }
}
#endif
