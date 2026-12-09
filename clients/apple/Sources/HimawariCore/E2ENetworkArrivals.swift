#if DEBUG
import Foundation

public final class E2ENetworkArrivals: @unchecked Sendable {
    public static let shared = E2ENetworkArrivals()
    public static let enabled = ProcessInfo.processInfo.environment["HIMAWARI_E2E_TIMING"] == "1"
    private static let limit = 400
    private static let prefixLength = 20
    private let lock = NSLock()
    private var lines: [String] = []

    public func received(_ line: String) {
        guard Self.enabled, line.contains("thread.execution_text"),
              let start = line.firstIndex(of: "{"),
              let event = try? JSONSerialization.jsonObject(with: Data(line[start...].utf8)) as? [String: Any],
              event["type"] as? String == "thread.execution_text",
              let payload = event["payload"] as? [String: Any],
              let offset = payload["offset"] as? Int,
              let text = payload["text"] as? String
        else { return }
        let at = Int(Date().timeIntervalSince1970 * 1000)
        let head = Data(String(text.prefix(Self.prefixLength)).utf8).base64EncodedString()
        lock.withLock {
            if lines.count < Self.limit { lines.append("\(at)|\(offset)|\(text.count)|\(head)") }
        }
    }

    public var summary: String { lock.withLock { lines.joined(separator: "\n") } }
}
#endif
