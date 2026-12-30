import SwiftUI

public struct BlockHeading<Door: View>: View {
    private let title: String
    private let door: Door

    public init(_ title: String, @ViewBuilder door: () -> Door) {
        self.title = title
        self.door = door()
    }

    public var body: some View {
        HStack(spacing: DesignTokens.Size.rowGap) {
            Text(title)
                .font(.subheadline)
                .foregroundStyle(Color.hmMuted)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityAddTraits(.isHeader)
            door
        }
        .padding(.top, TasksLayout.headingTop)
        .withoutCard()
    }
}

extension BlockHeading where Door == EmptyView {
    public init(_ title: String) {
        self.init(title) { EmptyView() }
    }
}

public struct DoorLabel: View {
    private let title: String

    public init(_ title: String) {
        self.title = title
    }

    public var body: some View {
        HStack(spacing: TasksLayout.kindGap) {
            Text(title)
                .font(.subheadline)
                .foregroundStyle(Color.hmMuted)
            RowChevron()
        }
        .frame(minWidth: DesignTokens.Size.minTapTarget, minHeight: DesignTokens.Size.minTapTarget, alignment: .trailing)
        .contentShape(Rectangle())
    }
}

extension View {
    public func withoutCard() -> some View {
        listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
    }

    public func wholeRowLink() -> some View {
        buttonStyle(.pressable)
            .navigationLinkIndicatorVisibility(.hidden)
    }
}
