import HimawariCore
import HimawariDesign
import SwiftUI

typealias SL = ManageLayout.SettingsSheet

struct SheetHeader: View {
    let title: String
    let action: () -> Void
    @Environment(\.herInSidebar) private var inSidebar

    var body: some View {
        if inSidebar {
            SystemNavigationTitle(Text(title))
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())
                .listRowSeparator(.hidden)
        } else {
            closeHeader
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())
                .listRowSeparator(.hidden)
        }
    }

    private var closeHeader: some View {
        HStack {
            Button(M.close, action: action)
            Spacer()
            Text(title).font(.headline).foregroundStyle(Color.hmText)
            Spacer()
            Button(M.close, action: action).hidden()
        }
        .navigationTitle(title)
    }
}

struct SettingsGroup<Rows: View>: View {
    let label: String?
    @ViewBuilder let rows: Rows

    var body: some View {
        Section {
            rows
        } header: {
            if let label {
                Text(label).foregroundStyle(Color.hmMuted)
            }
        }
    }
}

struct SettingsRow: View {
    let icon: IconName?
    var service: OutsideService? = nil
    let title: String
    var detail: String? = nil
    var note: String? = nil
    var warning: String? = nil
    var value: String? = nil
    var chevron = false
    var isOn: Bool? = nil
    var change: @MainActor (Bool) async -> Void = { _ in }

    var body: some View {
        if let isOn {
            ServerSwitch(isOn: isOn, change: change) { label }
        } else {
            HStack(spacing: SL.rowGap) {
                LabeledContent {
                    if let value {
                        Text(value).foregroundStyle(Color.hmMuted)
                    }
                } label: {
                    label
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if chevron {
                    RowChevron()
                }
            }
            .contentShape(Rectangle())
        }
    }

    private var label: some View {
        Label {
            VStack(alignment: .leading, spacing: SL.rowTextGap) {
                Text(title).foregroundStyle(Color.hmText)
                if let detail {
                    Text(detail).font(.footnote).foregroundStyle(Color.hmMuted)
                }
                if let note {
                    Text(note).font(.footnote).foregroundStyle(Color.hmMuted)
                }
                if let warning {
                    Text(warning).font(.footnote).foregroundStyle(Color.hmDanger)
                }
            }
        } icon: {
            if let service, let icon {
                ServiceLogo(service, fallback: icon)
            } else if let icon {
                RowIcon(icon)
            }
        }
        .labelStyle(SettingsRowLabelStyle(hasIcon: icon != nil))
    }
}

private struct SettingsRowLabelStyle: LabelStyle {
    let hasIcon: Bool

    func makeBody(configuration: Configuration) -> some View {
        if hasIcon {
            Label(configuration)
        } else {
            configuration.title
        }
    }
}

extension View {
    func outsideRowCard() -> some View {
        listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets(top: SL.rowTextGap, leading: 0, bottom: SL.rowTextGap, trailing: 0))
            .listRowSeparator(.hidden)
    }
}

struct DestructiveRow: View {
    let title: String
    var consequence: String? = nil
    let action: () -> Void

    var body: some View {
        Section {
            Button(role: .destructive, action: action) {
                Text(title).foregroundStyle(Color.hmDanger)
            }
        } footer: {
            if let consequence { Text(consequence).foregroundStyle(Color.hmMuted) }
        }
    }
}

struct SettingsPage<Content: View>: View {
    var title: String? = nil
    var close: (() -> Void)? = nil
    var systemBar = true
    @ViewBuilder let content: Content
    @Environment(\.herInSidebar) private var inSidebar

    var body: some View {
        GroupedPage(title) { content }
            .toolbar {
                if title != nil, !inSidebar, let close {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(M.close, action: close)
                    }
                }
            }
            #if os(iOS)
            .toolbar(systemBar ? .visible : .hidden, for: .navigationBar)
            #endif
    }
}

struct SegmentPicker<Value: Hashable>: View {
    @Binding var selection: Value
    let options: [(Value, String)]

    var body: some View {
        Picker(selection: $selection) {
            ForEach(options, id: \.0) { value, title in
                Text(title).tag(value)
            }
        } label: {
            EmptyView()
        }
        .pickerStyle(.segmented)
        .labelsHidden()
    }
}
