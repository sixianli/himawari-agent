import Foundation

public struct PairingRecord: Codable, Sendable, Equatable {
    public let origin: URL
    public let deviceId: String
    public var status: PairedDeviceStatus

    public init(origin: URL, deviceId: String, status: PairedDeviceStatus) {
        self.origin = origin
        self.deviceId = deviceId
        self.status = status
    }
}
