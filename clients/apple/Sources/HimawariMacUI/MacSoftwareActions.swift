#if os(macOS)
import Foundation
import HimawariCore

struct MacSoftwarePermission: DevicePermission {
    var id: String { "mac_software" }
    var name: LocalizedLine { ["zh-CN": "Mac 上的软件", "en": "apps on this Mac", "ja": "この Mac のアプリ"] }
    var settingsPath: LocalizedLine {
        ["zh-CN": "Himawari 的设置", "en": "Himawari's settings", "ja": "Himawari の設定"]
    }
    var purpose: LocalizedLine {
        [
            "zh-CN": "你叫 Himawari 用 Mac 上的软件办事时，它在后台读那个软件的窗口、点按钮、填字。每个软件第一次用都先问你。",
            "en": "When you ask Himawari to do something in a Mac app, it reads that app's window, clicks and types in the background. It asks before using each app for the first time.",
            "ja": "Mac のアプリでの作業を頼むと、Himawari がバックグラウンドでそのウィンドウを読み、クリックや入力をします。アプリごとに初回は確認します。",
        ]
    }
    var ask: LocalizedLine { name }
    var refusable: Bool { false }
    var shownToOwner: Bool { false }

    func status() async -> DevicePermissionStatus { .authorized }
    func request() async -> DevicePermissionStatus { .authorized }
}

struct MacSoftwareActions: DeviceActionHandler {
    let desk: MacSoftwareDesk

    var names: [String] { MacSoftwareRequest.names }
    var readOnly: Set<String> { MacSoftwareRequest.readOnly }
    var permission: DevicePermission { MacSoftwarePermission() }

    func snapshot(_ delivery: DeviceActionDelivery) async throws -> JSONObject? { nil }

    func perform(_ delivery: DeviceActionDelivery) async throws -> JSONObject {
        try await desk.perform(try MacSoftwareRequest(action: delivery.action, arguments: delivery.args), within: delivery.resultMaximumBytes)
    }

    func readBack(_ delivery: DeviceActionDelivery, made: JSONObject?) async throws -> DeviceActionReading { .unreadable }
}
#endif
