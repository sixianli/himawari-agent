#if os(macOS)
import Foundation
import Synchronization

public enum MessagesFile {
    public static var location: URL {
        FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Messages/chat.db")
    }

    public static func isReadable(_ file: URL = location) -> Bool {
        guard let handle = try? FileHandle(forReadingFrom: file) else { return false }
        defer { try? handle.close() }
        return (try? handle.read(upToCount: 16))?.isEmpty == false
    }
}

public final class MessagesSwitch: Sendable {
    private let on: Mutex<Bool>

    public init(_ on: Bool) {
        self.on = Mutex(on)
    }

    public var isOn: Bool { on.withLock { $0 } }
    public func turn(on isOn: Bool) { on.withLock { $0 = isOn } }
}
#endif
