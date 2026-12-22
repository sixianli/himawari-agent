import SwiftUI

public struct DetailPage<Subject: View, Facts: View, Actions: View, Removal: View>: View {
    private let title: String
    private let removalNote: String?
    private let subject: Subject
    private let facts: Facts
    private let actions: Actions
    private let removal: Removal

    public init(
        _ title: String,
        removalNote: String? = nil,
        @ViewBuilder subject: () -> Subject,
        @ViewBuilder facts: () -> Facts = { EmptyView() },
        @ViewBuilder actions: () -> Actions = { EmptyView() },
        @ViewBuilder removal: () -> Removal = { EmptyView() }
    ) {
        self.title = title
        self.removalNote = removalNote
        self.subject = subject()
        self.facts = facts()
        self.actions = actions()
        self.removal = removal()
    }

    public var body: some View {
        GroupedPage(title) {
            Section { subject }
            if Facts.self != EmptyView.self {
                Section { facts }
            }
            if Actions.self != EmptyView.self {
                Section { actions }
            }
            if Removal.self != EmptyView.self {
                Section {
                    removal
                } footer: {
                    if let removalNote {
                        Text(removalNote).foregroundStyle(Color.hmMuted)
                    }
                }
            }
        }
    }
}

public struct DetailBlock<Content: View>: View {
    private let caption: String
    private let content: Content

    public init(_ caption: String, @ViewBuilder content: () -> Content) {
        self.caption = caption
        self.content = content()
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: PageLayout.captionGap) {
            Text(caption)
                .font(.footnote)
                .foregroundStyle(Color.hmMuted)
            content
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}

public struct DetailText: View {
    private let caption: String
    private let text: String

    public init(_ caption: String, _ text: String) {
        self.caption = caption
        self.text = text
    }

    public var body: some View {
        DetailBlock(caption) {
            Text(text)
                .font(.body)
                .foregroundStyle(Color.hmText)
                .textSelection(.enabled)
        }
        .accessibilityElement(children: .combine)
    }
}

public struct DetailFact: View {
    private let label: String
    private let value: String

    public init(_ label: String, _ value: String) {
        self.label = label
        self.value = value
    }

    public var body: some View {
        LabeledContent {
            Text(value).foregroundStyle(Color.hmMuted)
        } label: {
            Text(label).foregroundStyle(Color.hmText)
        }
    }
}

public struct OutsideMark: View {
    public init() {}

    public var body: some View {
        Image(systemName: "arrow.up.right")
            .font(.footnote)
            .foregroundStyle(Color.hmMuted)
            .accessibilityHidden(true)
    }
}
