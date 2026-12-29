import HimawariDesign
import SwiftUI
#if os(iOS)
import UIKit
import UserNotifications
#endif

struct NotificationsPage: View {
    enum Alerts {
        case unknown
        case on
        case off
    }

    let store: QuietHoursStore
    let back: () -> Void
    @State private var failed = false
    @State private var saving: Task<Void, Never>?
    @State private var edits = 0
    @State private var alerts: Alerts = .unknown
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        SettingsPage(title: M.notificationsTitle) {
            if alerts == .off { phoneAlerts }
            if let hours = store.hours, let shown = store.shown {
                let start = shown.start
                let end = shown.end
                if hours.editable {
                    Section {
                        SettingsRow(
                            icon: nil,
                            title: M.quietWhen,
                            isOn: shown.enabled,
                            change: { value in change { $0.enabled = value } })
                        if shown.enabled {
                            ClockRow(title: M.quietFrom, time: start) { value in change { $0.start = value } }
                            ClockRow(title: M.quietTo, time: end) { value in change { $0.end = value } }
                        }
                    } footer: {
                        Text(shown.enabled ? M.quietNote(end: end.shortText()) : M.quietSayIt).foregroundStyle(Color.hmMuted)
                    }
                } else {
                    Section {
                        ForEach(hours.rules, id: \.ruleId) { rule in
                            SettingsRow(icon: nil, title: rule.summary)
                        }
                    } header: {
                        Text(M.quietWhen).foregroundStyle(Color.hmMuted)
                    } footer: {
                        Text(M.quietReadOnly).foregroundStyle(Color.hmMuted)
                    }
                }
            } else if store.phase == .loading {
                LoadingState().fillsPage()
            } else {
                EmptyStateView(Text(M.loadFailed)).fillsPage()
            }
            if alerts == .on { phoneAlerts }
        }
        .refreshable { await store.load() }
        .task { await store.load() }
        .task(id: scenePhase) { alerts = await Self.phoneAlertState() }
        .alert(M.actionFailed, isPresented: $failed) {}
    }

    private var phoneAlerts: some View {
        Section {
            Button(action: openSystemSettings) {
                HStack(spacing: SL.rowGap) {
                    SettingsRow(icon: nil, title: M.phoneAlerts, value: alerts == .off ? M.phoneAlertsOff : M.phoneAlertsOn)
                    OutsideMark()
                }
            }
            .accessibilityHint(M.openIPhoneSettings)
        } footer: {
            if alerts == .off { Text(M.alertsOffDetail).foregroundStyle(Color.hmDanger) }
        }
    }

    private static func phoneAlertState() async -> Alerts {
        #if os(iOS)
        switch await UNUserNotificationCenter.current().notificationSettings().authorizationStatus {
        case .notDetermined: .unknown
        case .denied: .off
        default: .on
        }
        #else
        .unknown
        #endif
    }

    private func openSystemSettings() {
        #if os(iOS)
        if let url = URL(string: UIApplication.openNotificationSettingsURLString) { openURL(url) }
        #endif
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

    private var label: some View {
        Text(title).foregroundStyle(Color.hmText)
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
