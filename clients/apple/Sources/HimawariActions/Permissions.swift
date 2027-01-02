import Foundation
import HimawariCore

func line(_ chinese: String, _ english: String, _ japanese: String) -> LocalizedLine {
    ["zh-CN": chinese, "en": english, "ja": japanese]
}

enum PrivacyPane {
    static func settings(_ anchor: String) -> DeviceAccessStep {
        #if os(macOS)
        .settings(page: "x-apple.systempreferences:com.apple.preference.security?\(anchor)")
        #else
        .settings(page: nil)
        #endif
    }
}

enum SettingsPath {
    static let app = line("“设置”App 里的 Himawari", "Settings › Himawari", "「設定」アプリの Himawari")
    static let home = line("“设置”App 里的 隐私与安全性 › 家庭", "Settings › Privacy & Security › Home", "「設定」アプリの プライバシーとセキュリティ › ホーム")
}

#if canImport(EventKit)
import EventKit

public struct CalendarPermission: DevicePermission {
    let entity: EKEntityType

    public var id: String { entity == .event ? "calendar" : "reminders" }

    public var name: LocalizedLine {
        entity == .event ? line("日历", "Calendar", "カレンダー") : line("提醒事项", "Reminders", "リマインダー")
    }

    public var settingsPath: LocalizedLine { SettingsPath.app }

    public var ask: LocalizedLine {
        entity == .event
            ? line("想看一下你的日历", "Wants to look at your calendar", "カレンダーを見せてください")
            : line("想用一下你的提醒事项", "Wants to use your reminders", "リマインダーを使わせてください")
    }

    public func step(from status: DevicePermissionStatus) -> DeviceAccessStep? {
        status == .denied ? PrivacyPane.settings(entity == .event ? "Privacy_Calendars" : "Privacy_Reminders") : .usual(from: status)
    }

    public var purpose: LocalizedLine {
        entity == .event
            ? line("你让 Himawari 建、改、删日程时，Himawari 在这台 iPhone 的日历里替你做，做完读回来核对一遍。",
                   "When you ask Himawari to add, change or delete an event, it does it in this iPhone's Calendar and reads it back to check.",
                   "予定の追加・変更・削除を頼むと、この iPhone のカレンダーで行い、読み返して確認します。")
            : line("你让 Himawari 记一件事或标成完成时，Himawari 在这台 iPhone 的“提醒事项”里替你做，做完读回来核对一遍。",
                   "When you ask Himawari to add a reminder or mark one done, it does it in this iPhone's Reminders and reads it back to check.",
                   "リマインダーの追加や完了を頼むと、この iPhone の「リマインダー」で行い、読み返して確認します。")
    }

    public func status() async -> DevicePermissionStatus {
        SystemAnswers.thisLaunch.status(of: id, system: system())
    }

    private func system() -> DevicePermissionStatus {
        switch EKEventStore.authorizationStatus(for: entity) {
        case .fullAccess: .authorized
        case .notDetermined: .notDetermined
        case .restricted: .unavailable
        default: .denied
        }
    }

    public func statusAfterSettings() async -> DevicePermissionStatus { await request() }

    public func request() async -> DevicePermissionStatus {
        await SystemAnswers.thisLaunch.ask(id, system: { system() }) {
            let asking = EKEventStore()
            if entity == .event { return try await asking.requestFullAccessToEvents() }
            return try await asking.requestFullAccessToReminders()
        }
    }
}
#endif

#if canImport(Contacts)
import Contacts

public struct ContactsPermission: DevicePermission {
    public init() {}

    public var id: String { "contacts" }
    public var name: LocalizedLine { line("通讯录", "Contacts", "連絡先") }
    public var settingsPath: LocalizedLine { SettingsPath.app }
    public var ask: LocalizedLine { line("想看一下你的通讯录", "Wants to look at your contacts", "連絡先を見せてください") }

    public func step(from status: DevicePermissionStatus) -> DeviceAccessStep? {
        status == .denied ? PrivacyPane.settings("Privacy_Contacts") : .usual(from: status)
    }

    public var purpose: LocalizedLine {
        line("你让 Himawari 改某个联系人的电话、邮箱或公司时，Himawari 在这台 iPhone 的通讯录里替你改，改之前先存一份原样。",
             "When you ask Himawari to change a contact's phone, email or company, it does it in this iPhone's Contacts and saves how it was first.",
             "連絡先の電話・メール・会社の変更を頼むと、この iPhone の連絡先で行い、変更前の状態を先に保存します。")
    }

    public func status() async -> DevicePermissionStatus {
        SystemAnswers.thisLaunch.status(of: id, system: Self.system())
    }

    private static func system() -> DevicePermissionStatus {
        switch CNContactStore.authorizationStatus(for: .contacts) {
        case .authorized, .limited: .authorized
        case .notDetermined: .notDetermined
        case .restricted: .unavailable
        default: .denied
        }
    }

    public func statusAfterSettings() async -> DevicePermissionStatus { await request() }

    public func request() async -> DevicePermissionStatus {
        await SystemAnswers.thisLaunch.ask(id, system: { Self.system() }) {
            try await CNContactStore().requestAccess(for: .contacts)
        }
    }
}
#endif
