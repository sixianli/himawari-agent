import Foundation

extension DeviceAPI {
    @discardableResult
    public func reportTimeZone(_ identifier: String, usedAt: Date, screen: OwnerScreen? = nil) async throws -> String {
        struct Body: Encodable {
            let timeZone: String
            let usedAt: String
            let screen: OwnerScreen?
        }
        struct Answer: Decodable { let timeZone: String }
        let body = try JSONEncoder().encode(Body(timeZone: identifier, usedAt: MessageSensing.timestamp(usedAt), screen: screen))
        let data = try await http.send(DeviceRequest(method: "POST", path: "time-zone", body: body))
        return try decode(Answer.self, data).timeZone
    }
}

@MainActor
public final class DeviceTimeZoneReporter {
    private let api: DeviceAPI
    private let zone: @Sendable () -> String
    private let screen: @MainActor () -> OwnerScreen?
    private let inForeground: @MainActor () -> Bool
    private let center: NotificationCenter
    private var observer: NSObjectProtocol?

    public init(
        api: DeviceAPI,
        inForeground: @escaping @MainActor () -> Bool,
        center: NotificationCenter = .default,
        zone: @escaping @Sendable () -> String = { TimeZone.autoupdatingCurrent.identifier },
        screen: @escaping @MainActor () -> OwnerScreen? = { nil }
    ) {
        self.api = api
        self.inForeground = inForeground
        self.center = center
        self.zone = zone
        self.screen = screen
    }

    public func start() {
        guard observer == nil else { return }
        observer = center.addObserver(forName: .NSSystemTimeZoneDidChange, object: nil, queue: nil) { [weak self] _ in
            let reporter = self
            Task { @MainActor in reporter?.systemTimeZoneChanged() }
        }
    }

    @discardableResult
    public func systemTimeZoneChanged() -> Task<Void, Never>? {
        guard inForeground() else { return nil }
        return ownerUsedNow()
    }

    public func stop() {
        if let observer { center.removeObserver(observer) }
        observer = nil
    }

    @discardableResult
    public func ownerUsedNow() -> Task<Void, Never> {
        let identifier = zone()
        let usedAt = api.http.correctedNow
        let screen = screen()
        let api = api
        return Task { _ = try? await api.reportTimeZone(identifier, usedAt: usedAt, screen: screen) }
    }
}
