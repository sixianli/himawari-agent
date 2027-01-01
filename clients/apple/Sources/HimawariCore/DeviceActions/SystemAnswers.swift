import Synchronization

public final class SystemAnswers: Sendable {
    public static let thisLaunch = SystemAnswers()

    private let answers = Mutex<[String: DevicePermissionStatus]>([:])

    public init() {}

    public func status(of permissionId: String, system: DevicePermissionStatus) -> DevicePermissionStatus {
        answers.withLock { answers in
            if system != .notDetermined { answers[permissionId] = nil }
            return answers[permissionId] ?? system
        }
    }

    public func ask(
        _ permissionId: String,
        system: @Sendable () -> DevicePermissionStatus,
        window: @Sendable () async throws -> Bool
    ) async -> DevicePermissionStatus {
        let before = status(of: permissionId, system: system())
        guard before == .notDetermined else { return before }
        let answer: DevicePermissionStatus = ((try? await window()) ?? false) ? .authorized : .denied
        answers.withLock { $0[permissionId] = answer }
        return status(of: permissionId, system: system())
    }
}
