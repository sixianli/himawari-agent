import HimawariCore
import HimawariDesign
import SwiftUI

public struct SensesView<Handover: View>: View {
    private let model: SensesModel
    private let close: (() -> Void)?
    private let handover: Handover
    @State private var path: [SenseItem]
    @Environment(\.dismiss) private var dismiss

    public init(model: SensesModel, opening: SenseItem? = nil, close: (() -> Void)? = nil, @ViewBuilder handover: () -> Handover) {
        self.model = model
        self.close = close
        self.handover = handover()
        _path = State(initialValue: opening.map { [$0] } ?? [])
    }

    public var body: some View {
        NavigationStack(path: $path) {
            overview
                .navigationDestination(for: SenseItem.self) { item in
                    SenseItemScreen(model: model, item: item) { path.leave(item) }
                }
        }
        .task { await model.refresh() }
        .alert(model.notice ?? "", isPresented: Binding(get: { model.notice != nil }, set: { if !$0 { model.notice = nil } })) {
            Button(L.text("detail.ok")) { model.notice = nil }
        }
    }

    private var overview: some View {
        GroupedPage(L.text("senses.title")) {
            Section {
                ForEach(model.items, id: \.self) { item in
                    if model.opens(item) {
                        NavigationLink(value: item) { SenseEntryLabel(model: model, item: item) }
                    } else {
                        SenseEntryLabel(model: model, item: item)
                    }
                }
            } header: {
                Text(L.text("senses.thisDevice")).foregroundStyle(Color.hmMuted)
            }
            Section {
                handover
            } header: {
                Text(L.text("senses.handedOver")).foregroundStyle(Color.hmMuted)
            }
        }
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button(L.text("senses.close"), systemImage: "xmark") { if let close { close() } else { dismiss() } }
            }
        }
    }
}

struct SenseSheet<Content: View>: View {
    let title: String
    let closes: Bool
    let back: () -> Void
    let content: Content

    init(title: String, closes: Bool = false, back: @escaping () -> Void, @ViewBuilder content: () -> Content) {
        self.title = title
        self.closes = closes
        self.back = back
        self.content = content()
    }

    var body: some View {
        content
            .padding(.horizontal, DesignTokens.Size.sheetPaddingHorizontal)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            .pageBackground()
            .navigationTitle(title)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                if closes {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(L.text("senses.close"), systemImage: "xmark", action: back)
                    }
                }
            }
    }
}

extension SenseItem {
    var icon: IconName {
        switch self {
        case .location: .mapPin
        case .calendar: .calendar
        case .health: .heartbeat
        case .contacts: .addressBook
        case .photos: .photo
        case .clipboard: .clipboard
        }
    }

    var largeIcon: IconName {
        switch self {
        case .location: .mapPinLarge
        case .calendar: .calendarLarge
        case .health: .heartbeatLarge
        case .contacts: .addressBookLarge
        case .photos: .photoLarge
        case .clipboard: .clipboardLarge
        }
    }
}
