import Synchronization

public final class SystemAnswers: Sendable {
    public static let thisLaunch = SystemAnswers()

    private let refused = Mutex<Set<String>>([])

    public init() {}

    public func status(of permissionId: String, system: DevicePermissionStatus) -> DevicePermissionStatus {
        refused.withLock { refused in
            guard refused.contains(permissionId) else { return system }
            if system == .notDetermined { return .denied }
            refused.remove(permissionId)
            return system
        }
    }

    public func ask(
        _ permissionId: String,
        system: @Sendable () -> DevicePermissionStatus,
        window: @Sendable () async throws -> Bool
    ) async -> DevicePermissionStatus {
        let before = status(of: permissionId, system: system())
        guard before == .notDetermined else { return before }
        let given = (try? await window()) ?? false
        if !given { refused.withLock { _ = $0.insert(permissionId) } }
        return status(of: permissionId, system: system())
    }
}
