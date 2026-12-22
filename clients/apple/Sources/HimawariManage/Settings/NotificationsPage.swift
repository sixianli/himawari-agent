import HimawariDesign
import SwiftUI
#if os(iOS)
import UIKit
import UserNotifications
#endif

struct NotificationsPage: View {
    let store: QuietHoursStore
    let back: () -> Void
    @State private var failed = false
    @State private var saving: Task<Void, Never>?
    @State private var edits = 0
    @State private var alertsOff = false
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        SettingsPage(title: M.notificationsTitle) {
            if alertsOff {
                SettingsGroup(label: nil) {
                    SettingsRow(icon: nil, title: M.alertsOffTitle, detail: M.alertsOffDetail)
                    Button(M.openIPhoneSettings, action: openAlertSettings)
                }
            }
            if let hours = store.hours, let shown = store.shown {
                let start = shown.start
                let end = shown.end
                if hours.editable {
                    SettingsGroup(label: M.quietWhen) {
                        SettingsRow(
                            icon: nil,
                            title: M.quietAtNight,
                            isOn: shown.enabled,
                            change: { value in change { $0.enabled = value } })
                        if shown.enabled {
                            ClockRow(title: M.quietFrom, time: start) { value in change { $0.start = value } }
                            ClockRow(title: M.quietTo, time: end) { value in change { $0.end = value } }
                        }
                    }
                    if shown.enabled {
                        note(M.quietNote(end: end.shortText()))
                    }
                } else {
                    SettingsGroup(label: M.quietWhen) {
                        ForEach(hours.rules, id: \.ruleId) { rule in
                            SettingsRow(icon: nil, title: rule.summary)
                        }
                    }
                    note(M.quietReadOnly)
                }
                note(M.quietSayIt)
            } else if store.phase == .loading {
                ProgressView().frame(maxWidth: .infinity, minHeight: DesignTokens.Size.emptyMinHeight)
            } else {
                EmptyStateView(Text(M.loadFailed)).frame(minHeight: DesignTokens.Size.emptyMinHeight)
            }
        }
        .refreshable { await store.load() }
        .task { await store.load() }
        .task(id: scenePhase) { alertsOff = await Self.alertsDenied() }
        .alert(M.actionFailed, isPresented: $failed) {}
    }

    private static func alertsDenied() async -> Bool {
        #if os(iOS)
        await UNUserNotificationCenter.current().notificationSettings().authorizationStatus == .denied
        #else
        false
        #endif
    }

    private func openAlertSettings() {
        #if os(iOS)
        if let url = URL(string: UIApplication.openNotificationSettingsURLString) { openURL(url) }
        #endif
    }

    private func note(_ text: String) -> some View {
        Text(text)
            .hmType(DesignTokens.TypeScale.caption)
            .foregroundStyle(Color.hmMuted)
            .padding(.horizontal, SL.groupLabelPadding)
            .outsideRowCard()
    }

    private func change(_ edit: (inout QuietHoursStore.Choice) -> Void) {
        store.edit(edit)
        edits += 1
        let mine = edits
        let previous = saving
        saving = Task {
            try? await Task.sleep(for: .milliseconds(600))
            guard mine == edits else { return }
            await previous?.value
            guard mine == edits else { return }
            do {
                try await store.saveDraft { $0.enabled ? M.quietAtNight : M.quietOff }
            } catch {
                failed = true
            }
        }
    }
}

struct ClockRow: View {
    let title: String
    let time: ClockTime
    let change: (ClockTime) -> Void
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(spacing: 0) {
            Group {
                if typeSize.isAccessibilitySize {
                    VStack(alignment: .leading, spacing: SL.rowTextGap) {
                        label
                        picker.labelsHidden()
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    picker
                }
            }
            .padding(.vertical, SL.rowPaddingVertical)
        }
    }

    private var label: some View {
        Text(title).hmType(SL.rowValue).foregroundStyle(Color.hmText)
    }

    private var picker: some View {
        DatePicker(selection: Binding(get: { date(time) }, set: { change(clock($0)) }), displayedComponents: .hourAndMinute) {
            label
        }
    }

    private func date(_ time: ClockTime) -> Date {
        Calendar.current.date(bySettingHour: time.hour, minute: time.minute, second: 0, of: Date()) ?? Date()
    }

    private func clock(_ date: Date) -> ClockTime {
        let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
        return ClockTime(hour: parts.hour ?? 0, minute: parts.minute ?? 0)
    }
}
