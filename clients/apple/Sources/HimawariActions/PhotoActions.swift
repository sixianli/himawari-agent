#if os(iOS)
import Foundation
import HimawariCore
import HimawariPhotos

public struct PhotoPermission: DevicePermission {
    let isOn: @Sendable () -> Bool?
    let turnOn: @Sendable () async -> Void

    public var id: String { "photos" }
    public var name: LocalizedLine { line("照片", "Photos", "写真") }
    public var settingsPath: LocalizedLine { SettingsPath.app }
    public var shownToOwner: Bool { false }
    public var ask: LocalizedLine { line("想看一下你的照片", "Wants to look at your photos", "写真を見せてください") }
    public var purpose: LocalizedLine {
        line("你问到拍过、截过的东西时，Himawari 当场在这台 iPhone 的照片里找，只取回挑中的。",
             "When you ask about something you photographed or captured, Himawari looks through Photos on this iPhone right then and brings back only what it picks.",
             "撮ったものやスクリーンショットについて聞くと、この iPhone の写真をその場で探し、選んだものだけを取り出します。")
    }

    public func status() async -> DevicePermissionStatus {
        let library = PhotoLibrary.authorization()
        if isOn() == false, library != .denied { return .switchedOff }
        return switch library {
        case .allowed, .limited: .authorized
        case .notAsked: .notDetermined
        case .restricted, .unavailable: .unavailable
        case .denied: .denied
        }
    }

    public func request() async -> DevicePermissionStatus {
        if isOn() == false { await turnOn() } else { _ = await PhotoLibrary.requestAuthorization() }
        return await status()
    }
}

public final class PhotoActions: DeviceActionHandler, @unchecked Sendable {
    static let locked = "PHOTOS_LOCKED"
    static let switchedOff = "PHOTOS_SWITCHED_OFF"
    static let unreadable = "PHOTOS_UNREADABLE"

    public let names = ["photos.find", "photos.open"]
    public let readOnly: Set<String> = ["photos.find", "photos.open"]
    public let permission: DevicePermission
    private let isOn: @Sendable () -> Bool?
    private let finder: PhotoFinder

    public init(isOn: @escaping @Sendable () -> Bool?, turnOn: @escaping @Sendable () async -> Void, finder: PhotoFinder) {
        self.isOn = isOn
        permission = PhotoPermission(isOn: isOn, turnOn: turnOn)
        self.finder = finder
    }

    public func snapshot(_ delivery: DeviceActionDelivery) async throws -> JSONObject? { [:] }

    public func perform(_ delivery: DeviceActionDelivery) async throws -> JSONObject {
        guard let on = isOn() else { throw DeviceActionFailure(.system(Self.locked)) }
        guard on else { throw DeviceActionFailure(.system(Self.switchedOff)) }
        do {
            if delivery.action == "photos.open" {
                return try await finder.open(try delivery.args.string("photoId"), for: delivery.id)
            }
            return try await finder.find(try PhotoQuestion(delivery.args), for: delivery.id)
        } catch PhotoFindError.locked {
            throw DeviceActionFailure(.system(Self.locked))
        } catch PhotoFindError.missing {
            throw DeviceActionFailure(.targetMissing)
        } catch let failure as DeviceActionFailure {
            throw failure
        } catch {
            throw DeviceActionFailure(.system(Self.unreadable))
        }
    }

    public func readBack(_ delivery: DeviceActionDelivery, made: JSONObject?) async throws -> DeviceActionReading {
        .unreadable
    }
}
#endif
