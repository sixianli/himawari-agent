import Foundation
import os

public enum PressTrace {
    private static let logger = Logger(subsystem: Bundle.main.bundleIdentifier ?? "himawari", category: "press-trace")

    public static func note(_ text: String) {
        logger.notice("\(text, privacy: .public)")
    }
}
