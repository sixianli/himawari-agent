import Foundation

public enum ReadAgain {
    public static let times = 5

    @discardableResult
    public static func untilRead(
        isolation: isolated (any Actor)? = #isolation,
        pause: (TimeInterval) async -> Void = { try? await Task.sleep(for: .seconds($0)) },
        _ read: () async -> Bool
    ) async -> Bool {
        if await read() { return true }
        for failures in 1...times {
            await pause(DeviceEventStream.backoff(failures: failures))
            if Task.isCancelled { return false }
            if await read() { return true }
        }
        return false
    }
}
