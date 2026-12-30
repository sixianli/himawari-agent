import SwiftUI

extension View {
    public func notedTitle(_ title: String, note: String? = nil, spoken: String? = nil) -> some View {
        modifier(NotedTitle(title: title, note: note, spoken: spoken))
    }
}

private struct NotedTitle: ViewModifier {
    let title: String
    let note: String?
    let spoken: String?

    func body(content: Content) -> some View {
        #if os(iOS)
        content
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    VStack(spacing: 0) {
                        Text(title)
                            .font(.headline)
                            .lineLimit(1)
                            .truncationMode(.middle)
                        if let note {
                            Text(note)
                                .font(.caption)
                                .foregroundStyle(Color.hmMuted)
                        }
                    }
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(spoken ?? [title, note].compactMap { $0 }.joined(separator: ", "))
                    .accessibilityAddTraits(.isHeader)
                }
            }
        #else
        content.pageHeader(title, note: note)
        #endif
    }
}
