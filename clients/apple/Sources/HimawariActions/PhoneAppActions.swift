#if os(iOS)
@preconcurrency import CoreBluetooth
import Foundation
import HimawariCore

public protocol PhoneErrandRunning: Sendable {
    func run(_ task: PhoneErrandTask) async throws -> JSONObject
}

public struct PhoneHandPermission: DevicePermission {
    public init() {}

    public var id: String { "phone-hand" }
    public var name: LocalizedLine { line("蓝牙", "Bluetooth", "Bluetooth") }
    public var settingsPath: LocalizedLine { SettingsPath.app }
    public var ask: LocalizedLine { line("想连一下那块小板子", "Wants to connect to the small board", "小さなボードに接続させてください") }
    public var purpose: LocalizedLine {
        line("要在别的 App 里替你看或查东西时，Himawari 用蓝牙叫醒那块小板子，由它点这台 iPhone。平时不连。",
             "To look something up in another app, Himawari wakes the small board over Bluetooth, and the board taps this iPhone. It stays disconnected otherwise.",
             "ほかのアプリで調べものをするとき、Bluetooth で小さなボードを起こし、ボードがこの iPhone をタップします。普段は接続しません。")
    }

    public func status() async -> DevicePermissionStatus { Self.map(CBCentralManager.authorization) }

    public func request() async -> DevicePermissionStatus {
        await BluetoothAsk().answer()
        return await status()
    }

    static func map(_ authorization: CBManagerAuthorization) -> DevicePermissionStatus {
        switch authorization {
        case .allowedAlways: .authorized
        case .notDetermined: .notDetermined
        case .restricted: .unavailable
        default: .denied
        }
    }
}

@MainActor
private final class BluetoothAsk: NSObject, @preconcurrency CBCentralManagerDelegate {
    private var central: CBCentralManager?
    private var waiting: CheckedContinuation<Void, Never>?

    func answer() async {
        guard CBCentralManager.authorization == .notDetermined else { return }
        await withCheckedContinuation { continuation in
            waiting = continuation
            central = CBCentralManager(delegate: self, queue: .main, options: [CBCentralManagerOptionShowPowerAlertKey: false])
        }
        central = nil
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        guard CBCentralManager.authorization != .notDetermined else { return }
        waiting?.resume()
        waiting = nil
    }
}

public struct PhoneAppActions: DeviceActionHandler {
    public let names = ["phone_apps.look_up"]
    public let readOnly: Set<String> = ["phone_apps.look_up"]
    public let takesMinutes: Set<String> = ["phone_apps.look_up"]
    public let permission: DevicePermission = PhoneHandPermission()
    private let errands: any PhoneErrandRunning

    public init(errands: any PhoneErrandRunning) {
        self.errands = errands
    }

    public func snapshot(_ delivery: DeviceActionDelivery) async throws -> JSONObject? { [:] }

    public func perform(_ delivery: DeviceActionDelivery) async throws -> JSONObject {
        try await errands.run(try PhoneErrandTask(delivery))
    }

    public func readBack(_ delivery: DeviceActionDelivery, made: JSONObject?) async throws -> DeviceActionReading { .unreadable }
}
#endif
